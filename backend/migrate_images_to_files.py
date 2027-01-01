"""One-time migration script to extract base64 dish images out of SQLite into backend/uploads/dishes/.

Usage:
    python backend/migrate_images_to_files.py --dry-run   # Preview how many images & MB will be moved
    python backend/migrate_images_to_files.py             # Extract blobs to files, update DB, and VACUUM
"""
import argparse
import base64
import hashlib
import os
import re
import sqlite3

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_DB = os.path.join(BASE_DIR, "recipes.db")
DISH_UPLOADS_DIR = os.path.join(BASE_DIR, "uploads", "dishes")

DATA_URI_RE = re.compile(r"^data:image/(jpeg|jpg|png|webp|gif|heic|heif);base64,(.+)$", re.IGNORECASE | re.DOTALL)
EXT_MAP = {
    "jpeg": ".jpg",
    "jpg": ".jpg",
    "png": ".png",
    "webp": ".webp",
    "gif": ".gif",
    "heic": ".heic",
    "heif": ".heif",
}


def migrate_images(db_path: str, dry_run: bool = False):
    if not os.path.exists(db_path):
        raise FileNotFoundError(f"Database not found: {db_path}")

    size_before_mb = os.path.getsize(db_path) / (1024 * 1024)
    conn = sqlite3.connect(db_path)
    try:
        rows = conn.execute(
            "SELECT id, image_url FROM recipes WHERE image_url LIKE 'data:image/%'"
        ).fetchall()

        print(f"Found {len(rows)} recipes with base64 images in {db_path} ({size_before_mb:.2f} MB).")
        if not rows:
            return

        if not dry_run:
            os.makedirs(DISH_UPLOADS_DIR, exist_ok=True)

        migrated = 0
        total_bytes = 0
        for recipe_id, data_uri in rows:
            match = DATA_URI_RE.match((data_uri or "").strip())
            if not match:
                print(f"  [SKIP] Recipe #{recipe_id}: unsupported data URI format")
                continue

            subtype = match.group(1).lower()
            raw_b64 = match.group(2)
            img_bytes = base64.b64decode(raw_b64)
            total_bytes += len(img_bytes)
            digest = hashlib.sha256(img_bytes).hexdigest()[:10]
            filename = f"migrated_{recipe_id}_{digest}{EXT_MAP.get(subtype, '.jpg')}"
            public_url = f"/uploads/dishes/{filename}"

            if dry_run:
                print(f"  [DRY-RUN] Recipe #{recipe_id} -> {public_url} ({len(img_bytes) / 1024:.1f} KB)")
            else:
                file_path = os.path.join(DISH_UPLOADS_DIR, filename)
                with open(file_path, "wb") as out_f:
                    out_f.write(img_bytes)
                conn.execute("UPDATE recipes SET image_url = ? WHERE id = ?", (public_url, recipe_id))
            migrated += 1

        if dry_run:
            print(f"[DRY-RUN] Would migrate {migrated} images ({total_bytes / (1024 * 1024):.2f} MB decoded).")
            return

        conn.commit()
        print(f"[MIGRATE] Updated {migrated} rows. Running VACUUM to reclaim SQLite space...")
        conn.execute("VACUUM")
    finally:
        conn.close()

    size_after_mb = os.path.getsize(db_path) / (1024 * 1024)
    print(f"[DONE] Database size: {size_before_mb:.2f} MB -> {size_after_mb:.2f} MB")


def main():
    parser = argparse.ArgumentParser(description="Extract base64 recipe dish images into backend/uploads/dishes/")
    parser.add_argument("--db", default=DEFAULT_DB, help="Path to SQLite database")
    parser.add_argument("--dry-run", action="store_true", help="Preview migration without modifying files or DB")
    args = parser.parse_args()
    migrate_images(args.db, dry_run=args.dry_run)


if __name__ == "__main__":
    main()
