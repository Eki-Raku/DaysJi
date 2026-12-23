import base64
import binascii
import hashlib
import json
import re
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError

from .auth import APIError, Session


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


class SyncRequest(Input):
    history: Identifier | None = None
    changes: list[Change] = Field(default_factory=list, max_length=1000)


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
    periods: dict[Period, PeriodChoice] | None = None
    ignored: bool | None = None


class Chain(Ordinary):
    name: str
    ids: list[Identifier]
    hidden: bool | None = None
    manual: bool | None = None
    frozen: bool | None = None


class Plan(Ordinary):
    title: str
    due: str
    mode: Literal["一次", "固定", "滚动"]
    n: int | float
    unit: Literal["天", "周", "个月", "年"]
    anchor: str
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
        fingerprint = hashlib.sha256(json_text(change.model_dump()).encode("utf-8")).digest()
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


def sync(conn, session: Session, changes: list[Change], now: float) -> dict:
    validated = [(change, *validate(change)) for change in changes]
    originals = {}
    conflicts = {}
    conn.execute("SAVEPOINT batch")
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

    if conflicts:
        conn.execute("ROLLBACK TO batch")
    conn.execute("RELEASE batch")
    items = conn.execute(
        """SELECT i.*, o.device, o.timestamp FROM items i LEFT JOIN operations o
           ON i.deleted = 0 AND i.kind NOT IN ('vault', 'envelope')
           AND o.account = i.account AND o.kind = i.kind AND o.item = i.id AND o.version = i.version
           WHERE i.account = ? ORDER BY i.kind, i.id""",
        (session.account,),
    )
    records = []
    for row in items:
        item = (row["kind"], row["id"])
        record = _format_item(row, *item)
        if row["device"]:
            record.update(device=row["device"], timestamp=row["timestamp"])
        records.append(record)
        if item in conflicts:
            conflicts[item] = record
    return {"items": records, "conflicts": list(conflicts.values())}
