from collections.abc import Callable
from contextlib import asynccontextmanager
from threading import Event, Thread
from time import time
from typing import Annotated

from fastapi import FastAPI, Header, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from pydantic import Field, SecretStr, StringConstraints
from starlette.datastructures import MutableHeaders
from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse

from .ai import AI, PHOTO_INSTRUCTIONS, CompatibleModel, PhotoRequest
from .auth import APIError, Auth, require_session, revoke_device
from .config import Settings
from .db import Database
from .google_login import GoogleLogin, Platform
from .sync import Identifier, Input, SyncRequest, history, sync

Code = Annotated[str, StringConstraints(pattern=r"^[0-9]{6}$")]
DeviceName = Annotated[str, StringConstraints(min_length=1, max_length=80)]
Authorization = Annotated[str | None, Header()]
BODY_LIMIT = 8 * 1024 * 1024


class EmailRequest(Input):
    email: Annotated[str, StringConstraints(min_length=1, max_length=254)]


class LoginRequest(EmailRequest):
    code: Code
    device: DeviceName


class GoogleChallengeRequest(Input):
    platform: Platform
    device: DeviceName


class GoogleCredentialRequest(GoogleChallengeRequest):
    nonce: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{43}$")]
    idToken: Annotated[SecretStr, Field(min_length=1, max_length=8192)]


class DeleteRequest(Input):
    code: Code


class DeviceRequest(Input):
    id: Identifier


class ConsentRequest(Input):
    enabled: bool


class RunRequest(Input):
    id: Identifier
    version: Annotated[int, Field(ge=1, le=9_007_199_254_740_991)]
    aiEpoch: Annotated[int, Field(ge=0, le=9_007_199_254_740_991)] | None = None


class RequestBoundary:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = False

        async def send_safe(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
                MutableHeaders(scope=message)["Cache-Control"] = "no-store"
            await send(message)

        try:
            if scope["method"] == "POST":
                data = bytearray()
                while True:
                    message = await receive()
                    if message["type"] == "http.disconnect":
                        return
                    chunk = message.get("body", b"")
                    if len(data) + len(chunk) > BODY_LIMIT:
                        await JSONResponse({"error": "请求内容过大，请分批同步"}, 413)(
                            scope, receive, send_safe
                        )
                        return
                    data.extend(chunk)
                    if not message.get("more_body"):
                        break

                async def replay():
                    nonlocal data
                    if data is None:
                        return await receive()
                    body = bytes(data)
                    data = None
                    return {"type": "http.request", "body": body, "more_body": False}

                await self.app(scope, replay, send_safe)
            else:
                await self.app(scope, receive, send_safe)
        except Exception:
            if started:
                raise
            await JSONResponse({"error": "服务暂不可用，请稍后再试"}, 500)(scope, receive, send_safe)


def create_app(
    settings: Settings | None = None,
    *,
    deliver: Callable[[str, str], None] | None = None,
    complete: Callable[[str], dict] | None = None,
    now: Callable[[], float] = time,
    start_worker: bool = True,
) -> FastAPI:
    settings = settings or Settings.from_env()
    db = Database(settings.database)
    auth = Auth(db, deliver or (settings.smtp.deliver if settings.smtp else None), now)
    google = GoogleLogin(db, settings, now)
    ai = AI(db, settings.model, now, complete)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        db.initialize()
        stopped = Event()
        worker = Thread(target=ai.work, args=(stopped,), name="daysji-ai", daemon=True)
        if start_worker:
            worker.start()
        try:
            yield
        finally:
            stopped.set()
            if start_worker:
                worker.join(timeout=2)

    app = FastAPI(
        lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None, redirect_slashes=False
    )
    app.state.ai = ai
    app.add_middleware(RequestBoundary)
    if settings.allowed_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=settings.allowed_origins,
            allow_methods=["POST"],
            allow_headers=["Authorization", "Content-Type"],
        )

    @app.exception_handler(APIError)
    async def api_error(_request: Request, exc: APIError):
        return JSONResponse({"error": exc.message}, exc.status)

    @app.exception_handler(RequestValidationError)
    async def validation_error(_request: Request, _exc: RequestValidationError):
        return JSONResponse({"error": "请求格式无效，请检查后重试"}, 422)

    @app.exception_handler(HTTPException)
    async def http_error(_request: Request, exc: HTTPException):
        message = {404: "找不到此服务", 405: "此服务仅支持 POST 请求"}.get(
            exc.status_code, "请求暂时无法处理"
        )
        return JSONResponse({"error": message}, exc.status_code, headers=exc.headers)

    def client_address(request: Request) -> str:
        return request.client.host if request.client else "unknown"

    @app.post("/v1/auth/code")
    def send_code(body: EmailRequest, request: Request):
        auth.send(body.email, client_address(request))
        return {}

    @app.post("/v1/auth/login")
    def login(body: LoginRequest, request: Request):
        return auth.login(body.email, body.code, body.device, client_address(request))

    @app.post("/v1/auth/google/challenge")
    def google_challenge(body: GoogleChallengeRequest, request: Request):
        return google.challenge(body.platform, body.device, client_address(request))

    @app.post("/v1/auth/google")
    def google_login(body: GoogleCredentialRequest, request: Request):
        return google.login(
            body.platform, body.device, body.nonce, body.idToken.get_secret_value(), client_address(request)
        )

    @app.post("/v1/me")
    def me(body: Input, authorization: Authorization = None):
        with db.transaction(write=False) as conn:
            current = now()
            session = require_session(conn, authorization, current)
            devices = conn.execute(
                """SELECT d.id, d.name FROM devices d JOIN sessions s ON s.device = d.id
                   WHERE d.account = ? AND s.expires > ? ORDER BY d.created, d.id""",
                (session.account, current),
            )
            return {
                "userId": session.account,
                "email": session.email,
                "deviceId": session.device,
                "devices": [dict(device) for device in devices],
                "ai": ai.authorized(session),
                "aiEpoch": session.ai_epoch,
                "provider": settings.model.provider if settings.model else "",
                "retention": settings.model.retention if settings.model else "",
                "configured": settings.model is not None,
                "syncPages": 1,
            }

    @app.post("/v1/logout")
    def logout(body: Input, authorization: Authorization = None):
        with db.transaction() as conn:
            session = require_session(conn, authorization, now())
            revoke_device(conn, session.account, session.device)
        return {}

    @app.post("/v1/account/delete")
    def delete_account(body: DeleteRequest, request: Request, authorization: Authorization = None):
        auth.delete_account(authorization, body.code, client_address(request))
        return {}

    @app.post("/v1/account/delete/google")
    def google_delete(body: GoogleCredentialRequest, request: Request, authorization: Authorization = None):
        google.delete_account(
            authorization, body.platform, body.device, body.nonce, body.idToken.get_secret_value(),
            client_address(request),
        )
        return {}

    @app.post("/v1/devices/revoke")
    def revoke(body: DeviceRequest, authorization: Authorization = None):
        with db.transaction() as conn:
            session = require_session(conn, authorization, now())
            revoke_device(conn, session.account, body.id)
        return {}

    @app.post("/v1/sync")
    def synchronize(request: Request, body: SyncRequest, authorization: Authorization = None):
        with db.transaction(write=bool(body.changes)) as conn:
            current = now()
            session = require_session(conn, authorization, current)
            reminders = request.headers.get("x-daysji-view") == "reminders"
            if reminders and (body.history or body.changes or body.page):
                raise APIError(400, "提醒核对只允许空查询")
            if body.history is not None:
                if body.page is not None:
                    raise APIError(400, "历史查询不支持分页参数")
                if body.changes:
                    raise APIError(400, "查询历史版本时不能同时写入")
                return history(conn, session, body.history)
            return sync(conn, session, body, current, reminders=reminders)

    @app.post("/v1/ai/consent")
    def ai_consent(body: ConsentRequest, authorization: Authorization = None):
        with db.transaction() as conn:
            session = require_session(conn, authorization, now())
            epoch = ai.consent(conn, session, body.enabled)
        return {"aiEpoch": epoch}

    @app.post("/v1/ai/clear")
    def ai_clear(body: Input, authorization: Authorization = None):
        with db.transaction() as conn:
            session = require_session(conn, authorization, now())
            conn.execute("DELETE FROM jobs WHERE account = ?", (session.account,))
        return {}

    @app.post("/v1/ai/photo")
    def enhance_photo(body: PhotoRequest, authorization: Authorization = None):
        # One interactive request. Never write a paper image or a draft to the sync/job tables.
        def check_access(expected_epoch=None):
            with db.transaction(write=False) as conn:
                session = require_session(conn, authorization, now())
                if not ai.authorized(session) or not settings.model or settings.model.provider != body.provider:
                    raise APIError(403, "AI 服务已变更，请重新确认")
                if expected_epoch is not None and session.ai_epoch != expected_epoch:
                    raise APIError(403, "AI 授权已变更，请重新确认")
                return session.ai_epoch
        epoch = check_access()
        content = body.material()
        try:
            output = CompatibleModel(settings.model).chat(PHOTO_INSTRUCTIONS, content, 8192 if body.kind == "image" else 3000)
            if not isinstance(output, str) or not output.strip() or len(output) > 32768:
                raise ValueError()
        except Exception:
            raise APIError(502, "识别未完成，请重试或检查模型能力") from None
        check_access(epoch)
        return {"output": output}

    @app.post("/v1/ai/run")
    def ai_run(body: RunRequest, authorization: Authorization = None):
        with db.transaction() as conn:
            current = now()
            session = require_session(conn, authorization, current)
            ai.enqueue(conn, session, body.id, body.version, body.aiEpoch, current)
        return {}

    @app.post("/v1/ai/results")
    def ai_results(body: Input, authorization: Authorization = None):
        with db.transaction(write=False) as conn:
            session = require_session(conn, authorization, now())
            return ai.results(conn, session)

    return app


app = create_app()
