"""Offline SQLite backup, rotation and filtered recovery."""
import argparse
import os
import re
import secrets
import sqlite3
import sys
from contextlib import closing, contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from time import time_ns

from .db import ORDINARY_KINDS_SQL, SCHEMA, WITHDRAWN, has_backup_marker, lifecycle
from .sync import entry_references, ordinary_value

DAY_NS = 86_400 * 1_000_000_000
MAX_DAYS = 30
SNAPSHOT_NAME = re.compile(r"daysji-([0-9]{19})-([0-9a-f]{32})\.sqlite3")


class BackupError(Exception):
    pass


def open_database(path: Path, *, mode: str = "ro", immutable: bool = False) -> sqlite3.Connection:
    if not path.is_file():
        raise BackupError("数据库文件不存在或不是普通文件")
    uri = f"{path.resolve().as_uri()}?mode={mode}"
    if immutable:
        uri += "&immutable=1"
    conn = sqlite3.connect(uri, uri=True, isolation_level=None)
    conn.row_factory = sqlite3.Row
    return conn


def check_database(conn: sqlite3.Connection) -> None:
    if [row[0] for row in conn.execute("PRAGMA integrity_check")] != ["ok"]:
        raise BackupError("数据库完整性校验失败")
    if conn.execute("PRAGMA foreign_key_check").fetchone() is not None:
        raise BackupError("数据库外键校验失败")


def live_state(conn: sqlite3.Connection) -> sqlite3.Row:
    if has_backup_marker(conn):
        raise BackupError("在线库参数不能指向历史备份")
    row = lifecycle(conn)
    if row is None:
        raise BackupError("请先升级并初始化在线库")
    return row


def marker(conn: sqlite3.Connection) -> tuple[int, str] | None:
    if not has_backup_marker(conn):
        return None
    row = conn.execute("SELECT created_ns, nonce FROM daysji_backup WHERE singleton = 1").fetchone()
    if (
        row is None or type(row[0]) is not int or not isinstance(row[1], str)
        or not SNAPSHOT_NAME.fullmatch(f"daysji-{row[0]}-{row[1]}.sqlite3")
    ):
        raise BackupError("备份标记无效")
    return row[0], row[1]


def check_age(created_ns: int) -> None:
    age = time_ns() - created_ns
    if not 0 <= age < MAX_DAYS * DAY_NS:
        raise BackupError("备份已到期或系统时钟早于备份时间")


@contextmanager
def staged_database(parent: Path):
    with TemporaryDirectory(prefix=".daysji-stage-", dir=parent) as folder:
        path = Path(folder) / "data.sqlite3"
        path.touch(mode=0o600, exist_ok=False)
        if not restricted(path):
            raise BackupError("暂存文件权限过宽")
        with closing(open_database(path, mode="rw")) as conn:
            yield path, conn


def publish(staged: Path, output: Path, created_ns: int) -> None:
    with staged.open("r+b") as file:
        os.fsync(file.fileno())
    check_age(created_ns)
    try:
        os.link(staged, output)
    except FileExistsError:
        raise BackupError("输出文件已存在") from None


def withdrawals(conn: sqlite3.Connection, account: str) -> dict[str, int]:
    return dict(conn.execute(
        "SELECT id, version FROM items WHERE account = ? AND kind = 'entry' AND deleted = ?",
        (account, WITHDRAWN),
    ))


def copy_records(source: sqlite3.Connection, target: sqlite3.Connection, account: str, withdrawn: dict) -> None:
    retained = {}
    for row in source.execute(f"SELECT * FROM items WHERE account = ? AND kind IN {ORDINARY_KINDS_SQL}", (account,)):
        kind, item = row["kind"], row["id"]
        if kind == "entry" and item in withdrawn:
            withdrawn[item] = max(withdrawn[item], row["version"])
            continue
        value = ordinary_value(kind, item, row["value"]) if not row["deleted"] else None
        if not row["deleted"] and (value is None or withdrawn.keys() & entry_references(kind, value)):
            continue
        target.execute(
            "INSERT INTO items VALUES (?, ?, ?, ?, ?, ?)",
            (account, kind, item, row["version"], row["deleted"], row["value"] if value is not None else None),
        )
        retained[kind, item] = not row["deleted"]
    for item, version in withdrawn.items():
        target.execute("INSERT INTO items VALUES (?, 'entry', ?, ?, ?, NULL)", (account, item, version, WITHDRAWN))
        retained["entry", item] = False
    target.executemany(
        "INSERT INTO operations VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (row for row in source.execute(
            f"SELECT * FROM operations WHERE account = ? AND kind IN {ORDINARY_KINDS_SQL}", (account,),
        ) if (row["kind"], row["item"]) in retained),
    )
    for row in source.execute("SELECT * FROM entry_history WHERE account = ?", (account,)):
        if retained.get(("entry", row["item"])):
            value = ordinary_value("entry", row["item"], row["value"])
            if value is not None and not withdrawn.keys() & entry_references("entry", value):
                target.execute("INSERT INTO entry_history VALUES (?, ?, ?, ?)", row)


def copy_database(source: sqlite3.Connection, target: sqlite3.Connection, state: sqlite3.Row, *, current=None) -> None:
    target.execute("PRAGMA foreign_keys = ON")
    target.executescript(SCHEMA)
    target.execute("BEGIN IMMEDIATE")
    target.execute(
        "UPDATE daysji_lifecycle SET lineage = ?, deletion_serial = ?", (state["lineage"], state["deletion_serial"]),
    )
    for account in source.execute("SELECT id, email, ai, ai_policy, ai_epoch FROM accounts"):
        account_id = account["id"]
        if current is not None and not current.execute("SELECT 1 FROM accounts WHERE id = ?", (account_id,)).fetchone():
            continue
        target.execute(
            "INSERT INTO accounts VALUES (?, ?, ?, ?, ?)",
            account if current is None else (account_id, account["email"], 0, None, account["ai_epoch"] + 1),
        )
        target.executemany("INSERT INTO google_identities VALUES (?, ?)", source.execute(
            "SELECT account, subject FROM google_identities WHERE account = ?", (account_id,),
        ))
        withdrawn = withdrawals(source, account_id)
        if current is not None:
            for item, version in withdrawals(current, account_id).items():
                withdrawn[item] = max(withdrawn.get(item, 0), version)
        copy_records(source, target, account_id, withdrawn)
    if current is None:
        for table, columns in (
            ("devices", "id, account, name, created"),
            ("sessions", "token, device, created, expires"),
            ("codes", "email, challenge, verifier, issued, expires, attempts, delivered"),
            ("google_challenges", "nonce_digest, platform, device, audience, issued, expires, claimed"),
            ("google_exclusions", "nonce_digest, proof"),
            ("limits", "scope, subject, timestamp"),
        ):
            placeholders = ", ".join("?" for _ in columns.split(","))
            target.executemany(f"INSERT INTO {table} ({columns}) VALUES ({placeholders})", source.execute(
                f"SELECT {columns} FROM {table}",
            ))
        target.executemany("INSERT INTO jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?)", (
            row for row in source.execute("SELECT * FROM jobs") if target.execute(
                "SELECT 1 FROM items WHERE account = ? AND kind = 'entry' AND id = ? AND version = ? AND deleted = 0",
                (row["account"], row["id"], row["version"]),
            ).fetchone()
        ))
    target.commit()
    check_database(target)


def restricted(path: Path) -> bool:
    if os.name != "nt":
        return not path.stat().st_mode & 0o077
    # Python 3.13 mkdir(0700) on NTFS grants owner rights, SYSTEM and admins.
    # Inspect the actual descriptor, including inherited ACEs on staged files.
    import win32security as security
    descriptor = security.GetFileSecurity(
        str(path), security.OWNER_SECURITY_INFORMATION | security.DACL_SECURITY_INFORMATION
    )
    acl = descriptor.GetSecurityDescriptorDacl()
    owner = security.ConvertSidToStringSid(descriptor.GetSecurityDescriptorOwner())
    allowed = {owner, "S-1-3-4", "S-1-5-18", "S-1-5-32-544"}
    if acl is None or not acl.GetAceCount():
        return False
    for index in range(acl.GetAceCount()):
        (kind, _flags), _, *other = acl.GetAce(index)
        if kind == security.ACCESS_DENIED_ACE_TYPE:
            continue
        if kind != security.ACCESS_ALLOWED_ACE_TYPE or security.ConvertSidToStringSid(other[-1]) not in allowed:
            return False
    return True


def create(database: Path, directory: Path) -> Path:
    if directory.is_symlink():
        raise BackupError("备份目录不能是符号链接")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not restricted(directory) or (os.name == "nt" and directory.is_junction()):
        raise BackupError("备份目录仅可授予所有者访问权限")
    created = time_ns()
    nonce = secrets.token_hex(16)
    output = directory / f"daysji-{created}-{nonce}.sqlite3"
    with staged_database(directory) as (staged, target):
        with closing(open_database(database)) as source:
            source.execute("BEGIN")
            state = live_state(source)
            check_database(source)
            copy_database(source, target, state)
        target.execute(
            """CREATE TABLE daysji_backup (
                   singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
                   created_ns INTEGER NOT NULL, nonce TEXT NOT NULL
               )"""
        )
        target.execute("INSERT INTO daysji_backup VALUES (1, ?, ?)", (created, nonce))
        publish(staged, output, created)
    return output


def prune(directory: Path, *, retention_days: int = MAX_DAYS) -> int:
    if not 1 <= retention_days <= MAX_DAYS:
        raise BackupError("备份保留天数须在 1 至 30 天之间")
    if directory.is_symlink():
        raise BackupError("备份目录不能是符号链接")
    cutoff = time_ns() - retention_days * DAY_NS
    removed = 0
    failed = False
    for path in directory.iterdir():
        name = SNAPSHOT_NAME.fullmatch(path.name)
        if not name or path.is_symlink() or not path.is_file():
            continue
        created = int(name[1])
        if created > cutoff:
            continue
        try:
            with closing(open_database(path, immutable=True)) as backup:
                managed = marker(backup) == (created, name[2])
            if managed:
                path.unlink()
                removed += 1
        except FileNotFoundError:
            continue
        except (BackupError, OSError, sqlite3.Error):
            failed = True
    if failed:
        raise BackupError("部分轮转候选文件无法核验或清理，请检查备份目录")
    return removed


def restore(backup: Path, current_database: Path, output: Path) -> None:
    if os.path.lexists(output):
        raise BackupError("输出文件已存在")
    # The operator supplies the latest authoritative online database with the
    # service stopped. Hold its writer lock through publication as well.
    with closing(open_database(current_database, mode="rw")) as current:
        current.execute("BEGIN IMMEDIATE")
        active = live_state(current)
        check_database(current)
        with closing(open_database(backup, immutable=True)) as source, staged_database(output.parent) as (staged, target):
            snapshot = marker(source)
            if snapshot is None:
                raise BackupError("只能恢复本工具生成的备份")
            created, _ = snapshot
            check_age(created)
            check_database(source)
            previous = lifecycle(source)
            if (
                previous is None
                or previous["lineage"] != active["lineage"]
                or previous["deletion_serial"] > active["deletion_serial"]
            ):
                raise BackupError("在线库来源或注销进度与备份不匹配")
            copy_database(source, target, active, current=current)
            publish(staged, output, created)


class CommandParser(argparse.ArgumentParser):
    def error(self, message: str) -> None:
        self.exit(2, "命令参数无效，请使用 --help 查看用法\n")


def main() -> int:
    parser = CommandParser(description="大世记 SQLite 备份、轮转和恢复")
    commands = parser.add_subparsers(dest="command", required=True)
    backup = commands.add_parser("create")
    backup.add_argument("--database", type=Path, required=True)
    backup.add_argument("--directory", type=Path, required=True)
    cleanup = commands.add_parser("prune")
    cleanup.add_argument("--directory", type=Path, required=True)
    cleanup.add_argument("--retention-days", type=int, default=MAX_DAYS)
    recovery = commands.add_parser("restore")
    recovery.add_argument("--backup", type=Path, required=True)
    recovery.add_argument("--current-db", type=Path, required=True)
    recovery.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        if args.command == "create":
            print(create(args.database, args.directory).name)
        elif args.command == "prune":
            print(f"已清理 {prune(args.directory, retention_days=args.retention_days)} 份到期备份")
        else:
            restore(args.backup, args.current_db, args.output)
            print("已生成恢复文件")
    except BackupError as error:
        print(error, file=sys.stderr)
        return 1
    except (OSError, sqlite3.Error):
        print("备份操作失败，请检查文件、权限、SQLite 状态及磁盘空间", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
