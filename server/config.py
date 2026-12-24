import os
import smtplib
import ssl
from dataclasses import dataclass, field
from email.message import EmailMessage
from pathlib import Path
from urllib.parse import urlsplit


@dataclass(frozen=True)
class SMTP:
    host: str
    port: int
    sender: str
    username: str = ""
    password: str = field(default="", repr=False)
    tls: str = "starttls"

    def __post_init__(self):
        if self.tls not in {"starttls", "ssl"} or bool(self.username) != bool(self.password):
            raise ValueError("请检查 SMTP TLS 与账号配置")

    def deliver(self, email: str, code: str) -> None:
        message = EmailMessage()
        message["From"] = self.sender
        message["To"] = email
        message["Subject"] = "大世记验证码"
        message.set_content(f"你的大世记验证码是 {code}，10 分钟内有效。请勿与他人分享。")
        context = ssl.create_default_context()
        client = (
            smtplib.SMTP_SSL(self.host, self.port, timeout=10, context=context)
            if self.tls == "ssl"
            else smtplib.SMTP(self.host, self.port, timeout=10)
        )
        with client:
            if self.tls == "starttls":
                client.starttls(context=context)
            if self.username:
                client.login(self.username, self.password)
            client.send_message(message)


@dataclass(frozen=True)
class Model:
    base_url: str
    api_key: str = field(repr=False)
    name: str
    provider: str
    retention: str

    def __post_init__(self):
        url = urlsplit(self.base_url)
        if (
            url.scheme != "https"
            or not url.hostname
            or url.username is not None
            or url.password is not None
            or url.query
            or url.fragment
        ):
            raise ValueError("云端 AI 服务地址必须为无凭证的 HTTPS Base URL")
        if not all((self.api_key, self.name, self.provider, self.retention)):
            raise ValueError("请完整配置云端 AI 服务、提供方及保留说明")


@dataclass(frozen=True)
class Settings:
    database: Path = Path(__file__).parent / ".data" / "daysji.sqlite3"
    allowed_origins: tuple[str, ...] = ()
    smtp: SMTP | None = None
    model: Model | None = None
    google_web_client_id: str = ""
    google_ios_client_id: str = ""
    google_android_client_id: str = ""
    google_android_release_client_id: str = ""

    @classmethod
    def from_env(cls):
        get = os.environ.get
        smtp = None
        resend_api_key = get("DAYSJI_RESEND_API_KEY", "").strip()
        if resend_api_key:
            generic_smtp_vars = (
                "DAYSJI_SMTP_HOST",
                "DAYSJI_SMTP_PORT",
                "DAYSJI_SMTP_FROM",
                "DAYSJI_SMTP_USER",
                "DAYSJI_SMTP_PASSWORD",
                "DAYSJI_SMTP_TLS",
            )
            if any(get(name) for name in generic_smtp_vars):
                raise ValueError("DAYSJI_RESEND_API_KEY 与 DAYSJI_SMTP_* 不能同时配置")
            smtp = SMTP(
                host="smtp.resend.com",
                port=465,
                sender="大世记 <no-reply@daysji.rakux.online>",
                username="resend",
                password=resend_api_key,
                tls="ssl",
            )
        elif get("DAYSJI_SMTP_HOST") and get("DAYSJI_SMTP_FROM"):
            tls = get("DAYSJI_SMTP_TLS", "starttls")
            smtp = SMTP(
                get("DAYSJI_SMTP_HOST"),
                int(get("DAYSJI_SMTP_PORT", "465" if tls == "ssl" else "587")),
                get("DAYSJI_SMTP_FROM"),
                get("DAYSJI_SMTP_USER", ""),
                get("DAYSJI_SMTP_PASSWORD", ""),
                tls,
            )
        model_values = tuple(
            get(f"DAYSJI_AI_{key}", "").strip()
            for key in (
                "BASE_URL",
                "API_KEY",
                "MODEL",
                "PROVIDER",
                "RETENTION",
            )
        )
        model = Model(*model_values) if all(model_values) else None
        origins = tuple(
            origin.strip() for origin in get("DAYSJI_ALLOWED_ORIGINS", "").split(",") if origin.strip()
        )
        if "*" in origins:
            raise ValueError("请配置具体的跨域来源")
        return cls(
            Path(get("DAYSJI_DB_PATH", str(cls.database))),
            origins,
            smtp,
            model,
            google_web_client_id=get("DAYSJI_GOOGLE_WEB_CLIENT_ID", "").strip(),
            google_ios_client_id=get("DAYSJI_GOOGLE_IOS_CLIENT_ID", "").strip(),
            google_android_release_client_id=get("DAYSJI_GOOGLE_ANDROID_RELEASE_CLIENT_ID", "").strip(),
            google_android_client_id=get("DAYSJI_GOOGLE_ANDROID_CLIENT_ID", "").strip(),
        )
