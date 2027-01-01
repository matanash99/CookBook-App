"""Safe online SQLite backup and restore-verification tool for CookBook App.

Uses SQLite's native `.backup()` API so it can run safely while Uvicorn is serving traffic.

Examples:
    python backend/backup_db.py                       # Backup backend/recipes.db & verify restore
    python backend/backup_db.py --keep 30             # Keep last 30 backups
    python backend/backup_db.py --restore-test path   # Test restoring an existing backup into temp dir
"""
import argparse
from datetime import datetime
import os
import shutil
import sqlite3
import tempfile

BASE_DIR = os.path.dirname(os.path.abspath(__file__))


def _resolve_default_db() -> str:
    url = os.getenv("COOKBOOK_DB_URL", "").strip()
    if url.startswith("sqlite:///"):
        # sqlite:////data/recipes.db -> /data/recipes.db ; sqlite:///C:/path -> C:/path
        return url[len("sqlite:///"):]
    return os.path.join(BASE_DIR, "recipes.db")


DEFAULT_DB = _resolve_default_db()
DEFAULT_OUT_DIR = os.getenv("COOKBOOK_BACKUPS_DIR", "").strip() or os.path.join(BASE_DIR, "backups")


def verify_backup_restore(backup_path: str) -> tuple[int, int]:
    """Copies backup to a temp directory and verifies SQLite integrity + core table reads."""
    if not os.path.exists(backup_path):
        raise FileNotFoundError(f"Backup file not found: {backup_path}")

    with tempfile.TemporaryDirectory(prefix="cookbook_restore_test_") as tmp_dir:
        restored_path = os.path.join(tmp_dir, "restored.db")
        shutil.copy2(backup_path, restored_path)

        conn = sqlite3.connect(restored_path)
        try:
            integrity = conn.execute("PRAGMA integrity_check").fetchone()
            if not integrity or integrity[0] != "ok":
                raise RuntimeError(f"SQLite integrity check failed: {integrity}")

            tables = {
                row[0]
                for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
            }
            if "users" not in tables or "recipes" not in tables:
                raise RuntimeError(f"Missing expected tables in backup. Found: {sorted(tables)}")

            user_count = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
            recipe_count = conn.execute("SELECT COUNT(*) FROM recipes").fetchone()[0]
            return int(user_count), int(recipe_count)
        finally:
            conn.close()


def create_online_backup(src_db: str, out_dir: str, keep: int = 14, verify: bool = True) -> str:
    if not os.path.exists(src_db):
        raise FileNotFoundError(f"Source database not found: {src_db}")

    os.makedirs(out_dir, exist_ok=True)
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    dst_path = os.path.join(out_dir, f"recipes_backup_{timestamp}.db")

    src_conn = sqlite3.connect(src_db)
    dst_conn = sqlite3.connect(dst_path)
    try:
        src_conn.backup(dst_conn)
    finally:
        dst_conn.close()
        src_conn.close()

    size_mb = os.path.getsize(dst_path) / (1024 * 1024)
    print(f"[BACKUP] Created: {dst_path} ({size_mb:.2f} MB)")

    if verify:
        users, recipes = verify_backup_restore(dst_path)
        print(f"[VERIFY] Restore integrity_check=ok · users={users}, recipes={recipes}")

    # Prune old backups beyond retention count
    backups = sorted(
        (
            os.path.join(out_dir, f)
            for f in os.listdir(out_dir)
            if f.startswith("recipes_backup_") and f.endswith(".db")
        ),
        key=os.path.getmtime,
        reverse=True,
    )
    for stale in backups[max(1, keep):]:
        os.remove(stale)
        print(f"[PRUNE] Removed old backup: {stale}")

    return dst_path


def main():
    parser = argparse.ArgumentParser(description="Online SQLite backup & restore verifier for CookBook App")
    parser.add_argument("--db", default=DEFAULT_DB, help="Path to source SQLite database")
    parser.add_argument("--out-dir", default=DEFAULT_OUT_DIR, help="Directory to store backup snapshots")
    parser.add_argument("--keep", type=int, default=14, help="Number of recent backups to keep (default: 14)")
    parser.add_argument("--no-verify", action="store_true", help="Skip restore integrity check")
    parser.add_argument("--restore-test", metavar="BACKUP_PATH", help="Only run restore test on an existing backup")
    args = parser.parse_args()

    if args.restore_test:
        users, recipes = verify_backup_restore(args.restore_test)
        print(f"[VERIFY] Restore test PASSED for {args.restore_test} · users={users}, recipes={recipes}")
        return

    create_online_backup(args.db, args.out_dir, keep=args.keep, verify=not args.no_verify)


if __name__ == "__main__":
    main()
