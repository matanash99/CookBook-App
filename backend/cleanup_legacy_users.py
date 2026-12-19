"""Safe utility to reset test users while keeping specified accounts (e.g. 'matan' and 'איילת אשכנזי').

Defaults to DRY-RUN mode (makes no changes unless --apply is passed) and creates a timestamped .bak copy first.
"""
import argparse
from datetime import datetime
import os
import shutil
import sqlite3

KEEP_USERNAMES = {"matan", "איילת אשכנזי"}


def cleanup_users(db_path: str, apply_changes: bool = False, reassign_recipes_to_matan: bool = True):
    if not os.path.exists(db_path):
        raise FileNotFoundError(f"Database not found: {db_path}")

    conn = sqlite3.connect(db_path)
    cur = conn.cursor()

    users = cur.execute("SELECT id, username, email, is_admin FROM users ORDER BY id").fetchall()
    keep_ids = set()
    remove_users = []
    matan_id = None

    for uid, uname, uemail, is_admin in users:
        norm_uname = (uname or "").strip()
        if norm_uname.lower() == "matan" or is_admin:
            matan_id = matan_id or uid
            keep_ids.add(uid)
        elif norm_uname in KEEP_USERNAMES:
            keep_ids.add(uid)
        else:
            remove_users.append((uid, uname, uemail))

    print(f"Database: {db_path}")
    print(f"Keeping user IDs: {sorted(keep_ids)}")
    print(f"Users slated for removal ({len(remove_users)}):")
    for uid, uname, uemail in remove_users:
        rcount = cur.execute("SELECT COUNT(*) FROM recipes WHERE owner_id = ?", (uid,)).fetchone()[0]
        print(f"  - id={uid} username={uname!r} email={uemail!r} recipes={rcount}")

    if not apply_changes:
        print("\n[DRY RUN] No changes written. Re-run with --apply to execute.")
        conn.close()
        return

    backup_path = f"{db_path}.{datetime.now().strftime('%Y%m%d_%H%M%S')}.bak"
    shutil.copy2(db_path, backup_path)
    print(f"\nCreated backup: {backup_path}")

    for uid, uname, _ in remove_users:
        cur.execute("DELETE FROM saved_recipes WHERE user_id = ?", (uid,))
        if reassign_recipes_to_matan and matan_id is not None:
            cur.execute("UPDATE recipes SET owner_id = ? WHERE owner_id = ?", (matan_id, uid))
        else:
            orphan_recipe_ids = [
                r[0] for r in cur.execute("SELECT id FROM recipes WHERE owner_id = ?", (uid,)).fetchall()
            ]
            for rid in orphan_recipe_ids:
                cur.execute("UPDATE recipes SET parent_recipe_id = NULL WHERE parent_recipe_id = ?", (rid,))
                cur.execute("DELETE FROM saved_recipes WHERE recipe_id = ?", (rid,))
                cur.execute("DELETE FROM ingredients WHERE recipe_id = ?", (rid,))
                cur.execute("DELETE FROM instructions WHERE recipe_id = ?", (rid,))
                cur.execute("DELETE FROM recipes WHERE id = ?", (rid,))
        cur.execute("DELETE FROM users WHERE id = ?", (uid,))

    conn.commit()
    conn.close()
    print("Cleanup applied successfully!")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Clean up test users while keeping matan and איילת אשכנזי.")
    parser.add_argument(
        "--db",
        default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "recipes.db"),
        help="Path to recipes.db",
    )
    parser.add_argument("--apply", action="store_true", help="Actually apply changes (creates backup first)")
    parser.add_argument(
        "--delete-recipes",
        action="store_true",
        help="Delete recipes owned by removed test users instead of reassigning them to matan",
    )
    args = parser.parse_args()
    cleanup_users(args.db, apply_changes=args.apply, reassign_recipes_to_matan=not args.delete_recipes)
