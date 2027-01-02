"""Integration tests for Stage 1 Scaling features:
- 7 SQLite performance indexes
- GZipMiddleware response compression (>= 1 KB)
- Optional server-side filtering (?category=, ?q=) and pagination (?limit=, ?offset=) on /api/recipes
- Edge Cache-Control headers on /robots.txt and /sitemap.xml
- Global daily AI scan budget cap
"""
import os
import sqlite3
import sys
import tempfile

tmp_dir = tempfile.mkdtemp(prefix="cookbook_stage1_test_")
test_db_path = os.path.join(tmp_dir, "stage1_test.db")

os.environ["COOKBOOK_DB_URL"] = f"sqlite:///{test_db_path}"
os.environ["JWT_SECRET_KEY"] = "stage1-scaling-test-secret-key-32-chars"

BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from fastapi.testclient import TestClient  # noqa: E402
import database  # noqa: E402
import main  # noqa: E402

os.environ["ADMIN_EMAILS"] = "admin@example.com"


def auth_header(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def register_and_login(client: TestClient, username: str, password: str = "Pass1234!") -> str:
    email = f"{username}@example.com"
    reg = client.post(
        "/api/register",
        json={
            "email": email,
            "password": password,
            "first_name": username,
            "last_name": "טסט",
            "display_name": username,
        },
    )
    assert reg.status_code == 200, reg.text
    login = client.post("/api/login", json={"identifier": email, "password": password})
    assert login.status_code == 200, login.text
    return login.json()["access_token"]


def create_public_recipe(client: TestClient, user_token: str, admin_token: str, title: str, category: str) -> int:
    res = client.post(
        "/api/recipes",
        headers=auth_header(user_token),
        json={
            "title": title,
            "category": category,
            "request_public": True,
            "ingredients": [{"item": "קמח", "weight_or_quantity": "2 כוסות"}],
            "instructions": ["לערבב ולאפות"],
        },
    )
    assert res.status_code == 200, res.text
    rid = res.json()["recipe_id"]
    app_res = client.post(
        f"/api/admin/recipes/{rid}/review",
        headers=auth_header(admin_token),
        json={"action": "approve"},
    )
    assert app_res.status_code == 200, app_res.text
    return rid


def run_tests():
    client = TestClient(main.app)

    # --- Test 1: All 7 SQLite performance indexes exist ---
    conn = sqlite3.connect(test_db_path)
    try:
        indexes = {
            row[0]
            for row in conn.execute("SELECT name FROM sqlite_master WHERE type='index'").fetchall()
        }
    finally:
        conn.close()

    expected_indexes = {
        "idx_recipes_vis_created",
        "idx_recipes_vis_views",
        "idx_recipes_vis_cat",
        "idx_recipes_owner",
        "idx_recipes_pub_req",
        "idx_app_events_type_created",
        "idx_recipe_reports_status",
    }
    missing = expected_indexes - indexes
    assert not missing, f"Missing expected SQLite indexes: {missing}"
    print("[PASS] 1. All 7 SQLite performance indexes created cleanly")

    # Seed users & 3 public recipes across 2 categories
    chef_token = register_and_login(client, "chef")
    admin_token = register_and_login(client, "admin")
    create_public_recipe(client, chef_token, admin_token, "עוגת שוקולד עשירה", "קינוחים")
    create_public_recipe(client, chef_token, admin_token, "מוס שוקולד מהיר", "קינוחים")
    create_public_recipe(client, chef_token, admin_token, "מרק עדשים חם", "מרקים")

    # --- Test 2: GZipMiddleware compresses >= 1 KB responses ---
    home_res = client.get("/", headers={"Accept-Encoding": "gzip"})
    assert home_res.status_code == 200
    assert home_res.headers.get("content-encoding") == "gzip", f"Expected gzip, got {home_res.headers}"
    print("[PASS] 2. GZipMiddleware compresses >= 1 KB responses")

    # --- Test 3: Server-side filtering & pagination on GET /api/recipes ---
    all_res = client.get("/api/recipes")
    assert all_res.status_code == 200
    assert len(all_res.json()) == 3

    cat_res = client.get("/api/recipes", params={"category": "קינוחים"})
    assert cat_res.status_code == 200
    assert len(cat_res.json()) == 2
    assert all(r["category"] == "קינוחים" for r in cat_res.json())

    search_res = client.get("/api/recipes", params={"q": "עדשים"})
    assert search_res.status_code == 200
    assert len(search_res.json()) == 1
    assert search_res.json()[0]["title"] == "מרק עדשים חם"

    page_res = client.get("/api/recipes", params={"limit": 1, "offset": 1})
    assert page_res.status_code == 200
    assert len(page_res.json()) == 1
    assert page_res.json()[0]["id"] == all_res.json()[1]["id"]
    print("[PASS] 3. Optional server-side filtering & pagination on /api/recipes")

    # --- Test 4: Cache-Control headers on /robots.txt and /sitemap.xml + HEAD probes ---
    for path in ("/robots.txt", "/sitemap.xml"):
        res = client.get(path)
        assert res.status_code == 200
        cc = res.headers.get("cache-control", "")
        assert "public" in cc and "max-age=60" in cc, f"Unexpected Cache-Control on {path}: {cc}"
    assert client.head("/").status_code == 200
    assert client.head("/api/health").status_code == 200
    print("[PASS] 4. Edge Cache-Control headers on /robots.txt and /sitemap.xml + HEAD probes")

    # --- Test 5: Global daily AI scan budget cap ---
    db = database.SessionLocal()
    try:
        db.add(database.AppEvent(event_type="scan_started"))
        db.commit()
    finally:
        db.close()

    orig_cap = main.MAX_GLOBAL_SCANS_PER_DAY
    main.MAX_GLOBAL_SCANS_PER_DAY = 1
    try:
        cap_res = client.post(
            "/api/upload-scan",
            headers=auth_header(chef_token),
            files={"file": ("test.png", b"\x89PNG\r\n\x1a\n", "image/png")},
        )
        assert cap_res.status_code == 503, cap_res.text
        assert "למכסה היומית" in cap_res.json()["detail"]
    finally:
        main.MAX_GLOBAL_SCANS_PER_DAY = orig_cap
    print("[PASS] 5. Global daily AI scan safety cap blocks excess scans with 503")

    print("\nAll Stage 1 scaling tests passed!")


if __name__ == "__main__":
    run_tests()
