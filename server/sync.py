import hashlib
import json
import re
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from .auth import APIError, Session
from .db import ORDINARY_KINDS_SQL, WITHDRAWN


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


Identifier = Annotated[
    str, StringConstraints(min_length=1, max_length=160, pattern=r"^[^\x00-\x1f\x7f]+$")
]
Version = Annotated[int, Field(ge=0, le=9_007_199_254_740_990)]
Kind = Literal["entry", "chain", "plan", "preferences"]


class Change(Input):
    kind: Kind
    id: Identifier
    base: Version
    opId: Identifier
    deleted: bool
    value: dict | None
    withdraw: bool = False


class Cursor(Input):
    kind: Kind
    id: Identifier


class Page(Input):
    snapshot: Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{32}$")] | None = None
    after: Cursor | None = None


class SyncRequest(Input):
    page: Page | None = None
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


SCHEMAS = {
    "entry": Entry,
    "chain": Chain,
    "plan": Plan,
    "preferences": Preferences,
}


def json_text(value) -> str:
    return json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":"))


def _contains_image(value) -> bool:
    if isinstance(value, dict):
        return any(_contains_image(item) for item in value.values())
    if isinstance(value, list):
        return any(_contains_image(item) for item in value)
    return isinstance(value, str) and "data:image/" in value.lower()


def validate_value(kind: str, item: str, value: dict) -> None:
    SCHEMAS[kind].model_validate(value)
    if (value.get("id", item) != item
            or value.get("private") is not None and value["private"] is not False
            or _contains_image(value)):
        raise ValueError("invalid ordinary value")


def ordinary_value(kind: str, item: str, raw: str | None) -> dict | None:
    if raw is None or kind not in SCHEMAS:
        return None
    try:
        value = json.loads(raw)
        validate_value(kind, item, value)
        return value
    except ValueError:
        return None


def validate(change: Change) -> tuple[str | None, bytes]:
    if change.withdraw and (change.kind != "entry" or not change.deleted):
        raise APIError(400, "只能撤回普通记录原文")
    if change.deleted != (change.value is None):
        raise APIError(400, "同步删除状态与数据不一致")
    value = change.value
    try:
        if value is not None:
            validate_value(change.kind, change.id, value)
        # Keep the original digest for retries originating in older clients.
        fields = change.model_dump(exclude=set() if change.withdraw else {"withdraw"})
        fingerprint = hashlib.sha256(json_text(fields).encode("utf-8")).digest()
        return (json_text(value) if value is not None else None, fingerprint)
    except ValueError:
        raise APIError(400, "同步数据格式无效，或包含仅限本机的内容") from None


def _format_item(row, kind: str, item: str, value: dict | None = None) -> dict:
    return {
        "kind": kind,
        "id": item,
        "version": row["version"] if row else 0,
        "deleted": value is None,
        "value": value,
    }


def entry_references(kind: str, value: dict) -> set[str]:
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
    current = conn.execute(
        "SELECT value FROM items WHERE account = ? AND kind = 'entry' AND id = ? AND deleted = 0",
        (session.account, item),
    ).fetchone()
    if not current or ordinary_value("entry", item, current["value"]) is None:
        return {"versions": []}
    records = conn.execute(
        """SELECT h.version, h.value, o.timestamp, o.device
           FROM entry_history h
           LEFT JOIN operations o ON o.account = h.account AND o.kind = 'entry'
             AND o.item = h.item AND o.version = h.version
           WHERE h.account = ? AND h.item = ? ORDER BY h.version DESC LIMIT 30""",
        (session.account, item),
    )
    return {
        "versions": [
            {
                "version": r["version"],
                "value": value,
                "timestamp": r["timestamp"],
                "device": r["device"],
            }
            for r in records
            if (value := ordinary_value("entry", item, r["value"])) is not None
        ]
    }


# Leave room for the JSON envelope and transport-specific escaping.
PAGE_BYTES = 7 * 1024 * 1024
PAGE_ROWS = 1000


def head(conn, account: str) -> str:
    return conn.execute(
        """SELECT coalesce((SELECT snapshot FROM sync_heads WHERE account = ?),
                           (SELECT snapshot FROM sync_origin WHERE singleton = 1))""", (account,)
    ).fetchone()[0]


def sync(conn, session: Session, body: SyncRequest, now: float, *, reminders=False) -> dict:
    changes, page = body.changes, body.page
    after = page.after if page else None
    if after and (changes or not page.snapshot):
        raise APIError(400, "续页需要快照且不能同时写入")
    same = bool(page and page.snapshot and page.snapshot == head(conn, session.account))
    if after and not same:
        return {"restart": True, "items": [], "conflicts": []}
    advanced = False
    validated = [(change, *validate(change)) for change in changes]
    originals = {}
    conflicts = {}
    conn.execute("SAVEPOINT batch")
    withdrawing = set()
    for change, value, fingerprint in validated:
        operation_key = (session.account, change.opId)
        previous = conn.execute(
            "SELECT kind, fingerprint FROM operations WHERE account = ? AND id = ?", operation_key
        ).fetchone()
        if previous:
            if previous["kind"] not in SCHEMAS or previous["fingerprint"] != fingerprint:
                raise APIError(400, "同步操作编号已被用于另一项变更")
            continue

        advanced = True
        item = (change.kind, change.id)
        key = (session.account, *item)
        row = conn.execute(
            "SELECT version, deleted, value FROM items WHERE account = ? AND kind = ? AND id = ?", key
        ).fetchone()
        existing = ordinary_value(*item, row["value"]) if row and not row["deleted"] else None
        if row and not row["deleted"] and existing is None:
            raise APIError(409, "该记录不可同步")
        originals.setdefault(item, _format_item(row, *item, existing))
        current_version = row["version"] if row else 0
        if current_version != change.base or (row and row["deleted"] and not change.deleted):
            conflicts[item] = originals[item]
            continue
        if change.withdraw:
            withdrawing.add(change.id)
        version = current_version
        deleted = WITHDRAWN if change.withdraw else int(change.deleted)
        if not row or not row["deleted"] or change.withdraw and row["deleted"] != WITHDRAWN:
            version += 1
            conn.execute(
                """INSERT INTO items VALUES (?, ?, ?, ?, ?, ?)
                   ON CONFLICT(account, kind, id) DO UPDATE SET version=excluded.version,
                   deleted=excluded.deleted, value=excluded.value""",
                (*key, version, deleted, value),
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

    if not conflicts and withdrawing:
        # Check the final batch state while the write transaction still excludes other devices.
        for row in conn.execute(
            f"SELECT * FROM items WHERE account = ? AND deleted = 0 AND kind IN {ORDINARY_KINDS_SQL}",
            (session.account,),
        ):
            item = (row["kind"], row["id"])
            value = ordinary_value(*item, row["value"])
            if value is not None and withdrawing & entry_references(item[0], value):
                conflicts[item] = originals.get(item) or _format_item(row, *item, value)
    if changes and not conflicts:
        withdrawn = {row[0] for row in conn.execute(
            "SELECT id FROM items WHERE account = ? AND kind = 'entry' AND deleted = ?",
            (session.account, WITHDRAWN),
        )}
        for change, value, _ in validated:
            if value and withdrawn & entry_references(change.kind, change.value):
                raise APIError(409, "关联记录已撤回，请同步后重新处理")
    if conflicts:
        conn.execute("ROLLBACK TO batch")
    conn.execute("RELEASE batch")
    # Also advance on v1 writes. A rolled-back batch or idempotent replay
    # leaves the cursor valid. Backup restores start with a new sync_origin.
    if advanced and not conflicts:
        conn.execute("INSERT OR REPLACE INTO sync_heads VALUES (?, lower(hex(randomblob(16))))",
                     (session.account,))
    delta = bool(changes and same and not conflicts)
    sql = f"""SELECT i.*, o.device, o.timestamp FROM items i LEFT JOIN operations o
              ON i.deleted = 0 AND o.account = i.account AND o.kind = i.kind
              AND o.item = i.id AND o.version = i.version
              WHERE i.account = ? AND i.kind IN {ORDINARY_KINDS_SQL}"""
    values = [session.account]
    if reminders:
        sql += " AND i.kind = 'preferences'"
    if after:
        sql += " AND (i.kind, i.id) > (?, ?)"
        values.extend((after.kind, after.id))
    if delta:
        sql += " AND (i.kind,i.id) IN (SELECT kind,item FROM operations WHERE account = ? AND id IN (" + (
            ",".join("?" for _ in changes) + "))"
        )
        values.extend([session.account, *(change.opId for change in changes)])
    items = conn.execute(sql + " ORDER BY i.kind, i.id", values)
    records = []
    conflicts_list = list(conflicts.values())
    size = len(json_text(conflicts_list).encode()) if page else 0
    if size > PAGE_BYTES:
        raise APIError(409, "冲突记录过多，请先重新拉取")
    cursor = None
    for row in items:
        item = (row["kind"], row["id"])
        value = ordinary_value(*item, row["value"]) if not row["deleted"] else None
        if not row["deleted"] and value is None:
            continue
        record = _format_item(row, *item, value)
        if item[0] == "entry" and row["deleted"] == WITHDRAWN:
            record["withdrawn"] = True
        if row["device"]:
            record.update(device=row["device"], timestamp=row["timestamp"])
        if page:
            size += len(json_text(record).encode()) + 1
            if len(records) >= PAGE_ROWS or size > PAGE_BYTES:
                if delta:
                    # This batch committed, but its acknowledgements do not
                    # fit. Return a full, paged view of the same transaction.
                    return sync(conn, session, SyncRequest(page=Page()), now)
                if not records and not conflicts:
                    raise APIError(413, "单条记录过大，请先缩短内容")
                if not records:
                    raise APIError(409, "冲突内容过多，请先重新拉取")
                cursor = {key: records[-1][key] for key in ("kind", "id")}
                break
        records.append(record)
        if not page and item in conflicts:
            conflicts[item] = record
    if not page:
        return {"items": records, "conflicts": list(conflicts.values())}
    return {"items": records, "conflicts": conflicts_list, "delta": delta,
            "snapshot": head(conn, session.account), "next": cursor}
