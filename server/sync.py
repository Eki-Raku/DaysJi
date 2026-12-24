import base64
import binascii
import hashlib
import json
import re
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError, model_validator

from .auth import APIError, Session
from . import vault_access


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


Identifier = Annotated[
    str, StringConstraints(min_length=1, max_length=160, pattern=r"^[^\x00-\x1f\x7f]+$")
]
Version = Annotated[int, Field(ge=0, le=9_007_199_254_740_990)]
Kind = Literal["entry", "chain", "plan", "preferences", "vault", "envelope"]


class Change(Input):
    kind: Kind
    id: Identifier
    base: Version
    opId: Identifier
    deleted: bool
    value: dict | None
    privacyTransfer: bool = False


Proof = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{43}$")]


class SyncRequest(Input):
    history: Identifier | None = None
    changes: list[Change] = Field(default_factory=list, max_length=1000)
    registerVault: Proof | None = Field(default=None, repr=False)
    vaultProof: Proof | None = Field(default=None, repr=False)
    inviteProof: Proof | None = Field(default=None, repr=False)


class Ordinary(Input):
    id: Identifier
    private: Literal[False] | None = None


class PeriodChoice(Input):
    selected: bool | None = None
    title: str | None = None


Period = Annotated[str, StringConstraints(pattern=r"^\d{4}(-\d{2})?$")]


class Entry(Ordinary):
    date: str
    time: str
    text: str
    tags: list[str]
    object: str
    action: str
    important: bool | None = None
    hidden: bool | None = None
    title: str | None = None
    source: str | None = None
    pending: bool | None = None
    icon: str | None = None
    writtenAt: str | None = None
    aiReferenceDate: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    periods: dict[Period, PeriodChoice] | None = None
    ignored: bool | None = None


class ReviewCover(Input):
    target: Identifier
    icon: Literal[
        "journal", "alarm", "camera", "shoe", "cup", "books", "house", "boat", "plant",
        "cake", "gift", "heart", "case", "car", "mountain", "music", "flower", "meal",
    ] | None


class Chain(Ordinary):
    name: str
    ids: list[Identifier]
    hidden: bool | None = None
    manual: bool | None = None
    frozen: bool | None = None
    reviewCover: ReviewCover | None = None

    @model_validator(mode="after")
    def validate_review_cover(self):
        slot = re.fullmatch(r"review-cover:(period|chain):[a-f0-9]{64}", self.id)
        if not slot and self.reviewCover is None:
            return self
        if not slot or self.reviewCover is None or not self.hidden or not self.frozen or self.ids:
            raise ValueError("invalid review cover")
        target = self.reviewCover.target
        if slot[1] == "period" and not re.fullmatch(r"[0-9]{4}(?:-(?:0[1-9]|1[0-2]))?", target):
            raise ValueError("invalid period")
        if self.id.rsplit(":", 1)[1] != hashlib.sha256(json_text(target).encode("utf-8")).hexdigest():
            raise ValueError("invalid review cover target")
        return self


class Plan(Ordinary):
    title: str
    due: str
    mode: Literal["一次", "固定", "滚动"]
    n: int | float
    unit: Literal["天", "周", "个月", "年"]
    anchor: str
    occurrence: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    source: str | None = None
    object: str
    action: str
    done: bool | None = None
    snooze: str | None = None
    completed: list[str] | None = None
    advance: int | float | None = None
    clock: str | None = None


class Preferences(Input):
    id: Identifier | None = None
    timezone: str | None = None
    timeZone: str | None = None
    due: bool | None = None
    memory: bool | None = None
    month: bool | None = None
    year: bool | None = None
    delivery: str | None = None
    omitted: list[str] | None = None
    deviceIds: list[Identifier] | None = None


class Ciphertext(Input):
    ciphertext: Annotated[str, StringConstraints(min_length=4, max_length=6 * 1024 * 1024)]


SCHEMAS = {
    "entry": Entry,
    "chain": Chain,
    "plan": Plan,
    "preferences": Preferences,
    "vault": Ciphertext,
    "envelope": Ciphertext,
}
OPAQUE_ID = re.compile(
    r"(?:[0-9a-fA-F]{32,128}|[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}|"
    r"[a-zA-Z0-9_-]{22,128})"
)


def json_text(value) -> str:
    return json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":"))


def _contains_image(value) -> bool:
    if isinstance(value, dict):
        return any(_contains_image(item) for item in value.values())
    if isinstance(value, list):
        return any(_contains_image(item) for item in value)
    return isinstance(value, str) and "data:image/" in value.lower()


def validate(change: Change) -> tuple[str | None, bytes]:
    private = change.kind in {"vault", "envelope"}
    if change.privacyTransfer and (change.kind != "entry" or not change.deleted):
        raise APIError(400, "私密转换只能撤下普通原文")
    if private and change.id != "root" and not OPAQUE_ID.fullmatch(change.id):
        raise APIError(400, "私密同步标识无效")
    if change.deleted != (change.value is None):
        raise APIError(400, "同步删除状态与数据不一致")
    value = change.value
    try:
        if value is not None:
            validated = SCHEMAS[change.kind].model_validate(value)
            if private:
                decoded = base64.b64decode(validated.ciphertext, validate=True)
                if base64.b64encode(decoded).decode("ascii") != validated.ciphertext:
                    raise ValueError("invalid base64")
            elif (
                value.get("id", change.id) != change.id
                or (value.get("private") is not None and value["private"] is not False)
                or _contains_image(value)
            ):
                raise ValueError("invalid ordinary value")
        # Keep the original digest for retries originating in older clients.
        fields = change.model_dump(exclude=set() if change.privacyTransfer else {"privacyTransfer"})
        fingerprint = hashlib.sha256(json_text(fields).encode("utf-8")).digest()
        return (json_text(value) if value is not None else None, fingerprint)
    except (ValidationError, ValueError, binascii.Error):
        raise APIError(400, "同步数据格式无效，或包含仅限本机的内容") from None


def _format_item(row, kind: str, item: str) -> dict:
    return {
        "kind": kind,
        "id": item,
        "version": row["version"] if row else 0,
        "deleted": bool(row["deleted"]) if row else True,
        "value": json.loads(row["value"]) if row and not row["deleted"] else None,
    }


def _entry_references(kind: str, value: dict) -> set[str]:
    if kind == "plan":
        return {value.get("source"), *(value.get("completed") or [])} - {None}
    if kind == "entry":
        return {value["source"]} if value.get("source") else set()
    if kind == "chain":
        return set(value["ids"])
    if kind == "preferences":
        return {re.sub(r"^\d{4}(?:-\d{2})?-", "", item) for item in value.get("omitted") or []}
    return set()


def history(conn, session: Session, item: str) -> dict:
    records = conn.execute(
        """SELECT h.version, h.value, o.timestamp, o.device
           FROM entry_history h JOIN items i
             ON i.account = h.account AND i.kind = 'entry' AND i.id = h.item AND i.deleted = 0
           LEFT JOIN operations o ON o.account = h.account AND o.kind = 'entry'
             AND o.item = h.item AND o.version = h.version
           WHERE h.account = ? AND h.item = ? ORDER BY h.version DESC LIMIT 30""",
        (session.account, item),
    )
    return {
        "versions": [
            {
                "version": r["version"],
                "value": json.loads(r["value"]),
                "timestamp": r["timestamp"],
                "device": r["device"],
            }
            for r in records
        ]
    }


def sync(conn, session: Session, body: SyncRequest, now: float) -> dict:
    changes = body.changes
    validated = [(change, *validate(change)) for change in changes]
    originals = {}
    conflicts = {}
    conn.execute("SAVEPOINT batch")
    protected, allowed = vault_access.grant(conn, session, body.vaultProof, now)
    if body.registerVault:
        if protected or body.vaultProof or body.inviteProof:
            raise APIError(409, "已有私密区，请重新验证")
        vault_access.enroll(conn, session, body.registerVault, changes)
        protected = allowed = True
    # A legacy account may read its old sealed copy to upgrade it. Every
    # new private write requires enrollment or an existing device grant.
    if not allowed and any(c.kind in ("vault", "envelope") for c in changes):
        raise APIError(403, "请先授权这台设备")
    if body.inviteProof:
        if not allowed:
            raise APIError(403, "请先授权这台设备")
        vault_access.invite_device(conn, session, changes, body.inviteProof, now)
    moving = [c for c in changes if c.privacyTransfer]
    if moving and (not allowed or not any(
        c.kind == "vault" and c.id == "root" and not c.deleted for c in changes
    )):
        raise APIError(409, "请同时提交并验证私密副本")
    moving_ids = {change.id for change in moving}
    for change, value, fingerprint in validated:
        operation_key = (session.account, change.opId)
        previous = conn.execute(
            "SELECT fingerprint FROM operations WHERE account = ? AND id = ?", operation_key
        ).fetchone()
        if previous:
            if previous["fingerprint"] != fingerprint:
                raise APIError(400, "同步操作编号已被用于另一项变更")
            continue

        item = (change.kind, change.id)
        key = (session.account, *item)
        row = conn.execute(
            "SELECT version, deleted, value FROM items WHERE account = ? AND kind = ? AND id = ?", key
        ).fetchone()
        originals.setdefault(item, _format_item(row, *item))
        current_version = row["version"] if row else 0
        if current_version != change.base or (row and row["deleted"] and not change.deleted):
            conflicts[item] = originals[item]
            continue
        if change.privacyTransfer:
            conn.execute("INSERT OR IGNORE INTO private_moves VALUES (?, ?)", (session.account, change.id))

        version = current_version
        if not (row and row["deleted"]):
            version += 1
            conn.execute(
                """INSERT INTO items VALUES (?, ?, ?, ?, ?, ?)
                   ON CONFLICT(account, kind, id) DO UPDATE SET version=excluded.version,
                   deleted=excluded.deleted, value=excluded.value""",
                (*key, version, change.deleted, value),
            )
            if change.kind == "entry":
                conn.execute(
                    "DELETE FROM jobs WHERE account = ? AND id = ?", (session.account, change.id)
                )
                if change.deleted:
                    conn.execute(
                        "DELETE FROM entry_history WHERE account = ? AND item = ?",
                        (session.account, change.id),
                    )
                elif row and row["value"]:
                    conn.execute(
                        "INSERT INTO entry_history VALUES (?, ?, ?, ?)",
                        (session.account, change.id, current_version, row["value"]),
                    )
                    conn.execute(
                        "DELETE FROM entry_history WHERE account = ? AND item = ? AND version <= ?",
                        (session.account, change.id, current_version - 30),
                    )
        conn.execute(
            "INSERT INTO operations VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (*operation_key, fingerprint, *item, version, session.device, now),
        )

    if not conflicts and moving_ids:
        # Check the final batch state while the write transaction still excludes other devices.
        for row in conn.execute(
            """SELECT * FROM items WHERE account = ? AND deleted = 0
               AND kind IN ('entry', 'plan', 'chain', 'preferences')""",
            (session.account,),
        ):
            if moving_ids & _entry_references(row["kind"], json.loads(row["value"])):
                item = (row["kind"], row["id"])
                conflicts[item] = originals.get(item) or _format_item(row, *item)
    if changes and not conflicts:
        private_ids = {
            row["item"] for row in conn.execute("SELECT item FROM private_moves WHERE account = ?", (session.account,))
        }
        for change, value, _ in validated:
            if value and private_ids & _entry_references(change.kind, change.value):
                raise APIError(409, "关联记录已移入私密区，请同步后重新处理")
    if conflicts:
        conn.execute("ROLLBACK TO batch")
        allowed = vault_access.authorized(conn, session)
    conn.execute("RELEASE batch")
    items = conn.execute(
        """SELECT i.*, o.device, o.timestamp, m.item AS moved FROM items i LEFT JOIN operations o
           ON i.deleted = 0 AND i.kind NOT IN ('vault', 'envelope')
           AND o.account = i.account AND o.kind = i.kind AND o.item = i.id AND o.version = i.version
           LEFT JOIN private_moves m ON m.account=i.account AND i.kind='entry' AND m.item=i.id
           WHERE i.account = ? AND (? OR i.kind NOT IN ('vault','envelope')
             OR (i.kind='envelope' AND i.id IN ('root', ?))) ORDER BY i.kind, i.id""",
        (session.account, allowed or not protected, session.device),
    )
    records = []
    for row in items:
        item = (row["kind"], row["id"])
        record = _format_item(row, *item)
        if row["moved"] and row["deleted"]:
            record["privacyTransfer"] = True
        if row["device"]:
            record.update(device=row["device"], timestamp=row["timestamp"])
        records.append(record)
        if item in conflicts:
            conflicts[item] = record
    return {"items": records, "conflicts": list(conflicts.values())}
