"""Inspect one or more operator-selected live files or snapshots without changing them."""
import argparse
import json
from contextlib import closing
from pathlib import Path

from .backup import open_database
from .db import legacy_counts


def main() -> int:
    parser = argparse.ArgumentParser(description="只读核验旧私密记录，仅输出文件序号和计数")
    parser.add_argument("files", nargs="+", type=Path)
    failed = False
    for index, path in enumerate(parser.parse_args().files, 1):
        with closing(open_database(path)) as db:
            db.execute("BEGIN")
            counts = legacy_counts(db)
            print(json.dumps({"file": index, "counts": counts}))
            failed |= any(counts.values()) or not {"items", "operations"}.issubset(counts)
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
