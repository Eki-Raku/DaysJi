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

from .db import has_backup_marker, lifecycle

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
        with closing(open_database(path, mode="rw")) as conn:
            yield path, conn


def publish(staged: Path, output: Path, created_ns: int) -> None:
    with staged.open("rb") as file:
        os.fsync(file.fileno())
    check_age(created_ns)
    try:
        os.link(staged, output)
    except FileExistsError:
        raise BackupError("输出文件已存在") from None


def create(database: Path, directory: Path) -> Path:
    if directory.is_symlink():
        raise BackupError("备份目录不能是符号链接")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if directory.stat().st_mode & 0o077:
        raise BackupError("备份目录仅可授予所有者访问权限")
    created = time_ns()
    nonce = secrets.token_hex(16)
    output = directory / f"daysji-{created}-{nonce}.sqlite3"
    with staged_database(directory) as (staged, target):
        with closing(open_database(database)) as source:
            live_state(source)
            source.backup(target)
        target.execute("PRAGMA journal_mode = DELETE")
        live_state(target)
        check_database(target)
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


def scrub(target: sqlite3.Connection, current: sqlite3.Connection, serial: int) -> None:
    target.execute("PRAGMA foreign_keys = ON")
    target.execute("PRAGMA secure_delete = ON")
    target.execute("PRAGMA temp_store = MEMORY")
    target.execute("BEGIN IMMEDIATE")
    # Account identifiers survive an email change and are never reused by registration.
    target.execute("CREATE TEMP TABLE retained_accounts (id TEXT PRIMARY KEY)")
    target.executemany("INSERT INTO retained_accounts VALUES (?)", current.execute("SELECT id FROM accounts"))
    target.execute("DELETE FROM accounts WHERE id NOT IN (SELECT id FROM retained_accounts)")
    for guard in target.execute("SELECT account, verifier FROM vault_guard"):
        active = current.execute("SELECT verifier FROM vault_guard WHERE account = ?", (guard[0],)).fetchone()
        if active is None or active[0] != guard[1]:
            raise BackupError("备份中的私密恢复凭据已失效")

    # Devices cascade to sessions, device grants and invite verifiers. Keep the
    # matching root envelope and its still-current proof for recovery.
    for table in ("devices", "codes", "google_challenges", "limits", "jobs"):
        target.execute(f"DELETE FROM {table}")
    target.execute("DELETE FROM items WHERE kind = 'envelope' AND id <> 'root'")
    target.execute("DELETE FROM operations WHERE kind = 'envelope' AND item <> 'root'")
    target.execute("UPDATE accounts SET ai = 0, ai_policy = NULL, ai_epoch = ai_epoch + 1")
    target.execute("UPDATE daysji_lifecycle SET deletion_serial = ?", (serial,))
    target.execute("DROP TABLE daysji_backup")
    target.commit()
    target.execute("VACUUM")
    check_database(target)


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
            source.backup(target)
            target.execute("PRAGMA journal_mode = DELETE")
            check_database(target)
            previous = lifecycle(target)
            if (
                previous is None
                or previous["lineage"] != active["lineage"]
                or previous["deletion_serial"] > active["deletion_serial"]
            ):
                raise BackupError("在线库来源或注销进度与备份不匹配")
            scrub(target, current, active["deletion_serial"])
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
