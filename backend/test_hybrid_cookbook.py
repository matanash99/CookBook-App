"""End-to-end integration tests for the Hybrid Personal Cookbook + Community Discovery model."""
import os
import sqlite3
import sys
import tempfile

# Point database.py at an isolated temporary SQLite file before importing backend modules
tmp_dir = tempfile.mkdtemp(prefix="cookbook_hybrid_test_")
legacy_db_path = os.path.join(tmp_dir, "legacy_test.db")

# 1. Simulate a pre-migration legacy database with an existing recipe
legacy_conn = sqlite3.connect(legacy_db_path)
legacy_conn.executescript(
    """
    CREATE TABLE users (
        id INTEGER PRIMARY KEY,
        username VARCHAR UNIQUE,
        hashed_password VARCHAR,
        is_admin BOOLEAN
    );
    CREATE TABLE recipes (
        id INTEGER PRIMARY KEY,
        title VARCHAR,
        category VARCHAR,
        image_url VARCHAR,
        owner_id INTEGER REFERENCES users(id),
        views INTEGER DEFAULT 0,
        created_at DATETIME
    );
    CREATE TABLE ingredients (
        id INTEGER PRIMARY KEY,
        item VARCHAR,
        amount VARCHAR,
        recipe_id INTEGER REFERENCES recipes(id)
    );
    CREATE TABLE instructions (
        id INTEGER PRIMARY KEY,
        step_number INTEGER,
        instruction_text VARCHAR,
        recipe_id INTEGER REFERENCES recipes(id)
    );
    CREATE TABLE saved_recipes (
        user_id INTEGER REFERENCES users(id),
        recipe_id INTEGER REFERENCES recipes(id),
        PRIMARY KEY (user_id, recipe_id)
    );
    INSERT INTO users (id, username, hashed_password, is_admin) VALUES (1, 'legacy_chef', 'x', 0);
    INSERT INTO recipes (id, title, category, owner_id, views) VALUES (1, 'עוגת שוקולד עסיסית', 'עוגות ועוגיות', 1, 42);
    """
)
legacy_conn.commit()
legacy_conn.close()

os.environ["COOKBOOK_DB_URL"] = f"sqlite:///{legacy_db_path}"
os.environ["ADMIN_EMAILS"] = "matan@example.com"
BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from fastapi.testclient import TestClient  # noqa: E402
import main  # noqa: E402

os.environ["ADMIN_EMAILS"] = "matan@example.com"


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
            "last_name": "שף",
            "display_name": username,
        },
    )
    assert reg.status_code == 200, reg.text
    login = client.post("/api/login", json={"identifier": email, "password": password})
    assert login.status_code == 200, login.text
    return login.json()["access_token"]


def run_tests():
    client = TestClient(main.app)

    # --- Test 1: Legacy pre-migration recipe backfilled to 'public' ---
    pub_list = client.get("/api/recipes")
    assert pub_list.status_code == 200
    titles = [r["title"] for r in pub_list.json()]
    assert "עוגת שוקולד עסיסית" in titles, f"Legacy recipe should be backfilled public, got {titles}"
    print("[PASS] 1. Legacy SQLite migration & public backfill")

    # Register users: alice, bob, and matan (admin)
    alice_token = register_and_login(client, "alice")
    bob_token = register_and_login(client, "bob")
    admin_token = register_and_login(client, "matan")

    # --- Test 2: Default upload is 'private' and hidden from public feeds & other users ---
    priv_res = client.post(
        "/api/recipes",
        headers=auth_header(alice_token),
        json={
            "title": "הקובה הסודי של סבתא",
            "category": "מרקים",
            "ingredients": [{"item": "סולת", "weight_or_quantity": "2 כוסות"}],
            "instructions": ["ללוש היטב", "לבשל במרק"],
        },
    )
    assert priv_res.status_code == 200, priv_res.text
    priv_id = priv_res.json()["recipe_id"]
    assert priv_res.json()["visibility"] == "private"

    # Public catalog, top10, and recent must NOT include Alice's private recipe
    for endpoint in ("/api/recipes", "/api/recipes/top10", "/api/recipes/recent"):
        feed_ids = [r["id"] for r in client.get(endpoint).json()]
        assert priv_id not in feed_ids, f"Private recipe leaked in {endpoint}"

    # Owner and Admin can view private recipe; Bob and anonymous get 403
    assert client.get(f"/api/recipes/{priv_id}", headers=auth_header(alice_token)).status_code == 200
    assert client.get(f"/api/recipes/{priv_id}", headers=auth_header(admin_token)).status_code == 200
    assert client.get(f"/api/recipes/{priv_id}", headers=auth_header(bob_token)).status_code == 403
    assert client.get(f"/api/recipes/{priv_id}").status_code == 403
    assert client.post(f"/api/recipes/{priv_id}/save", headers=auth_header(bob_token)).status_code == 403
    assert client.post(f"/api/recipes/{priv_id}/fork", headers=auth_header(bob_token)).status_code == 403
    print("[PASS] 2. Private-by-default uploads & strict 403 access control")

    # --- Test 3: Family link sharing ('unlisted' + share_token) ---
    share_patch = client.patch(
        f"/api/recipes/{priv_id}/visibility",
        headers=auth_header(alice_token),
        json={"visibility": "unlisted"},
    )
    assert share_patch.status_code == 200
    share_token = share_patch.json()["share_token"]
    assert share_token and len(share_token) >= 10

    # Still hidden from public Discover
    assert priv_id not in [r["id"] for r in client.get("/api/recipes").json()]

    # Without token -> 403; wrong token -> 403; valid ?share= token -> 200 (both guest & Bob)
    assert client.get(f"/api/recipes/{priv_id}", headers=auth_header(bob_token)).status_code == 403
    assert client.get(f"/api/recipes/{priv_id}?share=wrongtoken", headers=auth_header(bob_token)).status_code == 403
    assert client.get(f"/api/recipes/{priv_id}?share={share_token}").status_code == 200
    assert client.get(f"/api/recipes/{priv_id}?share={share_token}", headers=auth_header(bob_token)).status_code == 200

    # Bob bookmarks Alice's unlisted family recipe using the valid share token
    save_unlisted = client.post(
        f"/api/recipes/{priv_id}/save?share={share_token}",
        headers=auth_header(bob_token),
    )
    assert save_unlisted.status_code == 200
    print("[PASS] 3. Unlisted family link sharing (?share= token)")

    # --- Test 4: Unified Personal Cookbook (/api/users/me/cookbook) ---
    alice_cookbook = client.get("/api/users/me/cookbook", headers=auth_header(alice_token)).json()
    assert any(r["id"] == priv_id and r["is_mine"] is True for r in alice_cookbook)

    bob_cookbook = client.get("/api/users/me/cookbook", headers=auth_header(bob_token)).json()
    assert any(r["id"] == priv_id and r["is_mine"] is False and r["is_saved"] is True for r in bob_cookbook)
    print("[PASS] 4. Unified Personal Cookbook combines owned & saved recipes")

    # --- Test 5: Public recipe + Forking ('Make My Version') + Lineage ---
    alice_pub = client.post(
        "/api/recipes",
        headers=auth_header(alice_token),
        json={
            "title": "שקשוקה ירוקה",
            "category": "ארוחת בוקר",
            "visibility": "public",
            "ingredients": [{"item": "תרד", "weight_or_quantity": "חבילה"}],
            "instructions": ["לאדות תרד", "להוסיף ביצים"],
        },
    )
    assert alice_pub.status_code == 200
    pub_id = alice_pub.json()["recipe_id"]
    assert pub_id in [r["id"] for r in client.get("/api/recipes").json()]

    fork_res = client.post(f"/api/recipes/{pub_id}/fork", headers=auth_header(bob_token))
    assert fork_res.status_code == 200
    fork_id = fork_res.json()["recipe_id"]
    assert fork_res.json()["visibility"] == "private"

    # Fork must NOT pollute public Discover, MUST appear in Bob's personal cookbook, and MUST track lineage
    assert fork_id not in [r["id"] for r in client.get("/api/recipes").json()]
    fork_detail = client.get(f"/api/recipes/{fork_id}", headers=auth_header(bob_token)).json()
    assert fork_detail["parent_recipe_id"] == pub_id
    assert fork_detail["parent_recipe"]["title"] == "שקשוקה ירוקה"
    assert fork_detail["parent_recipe"]["owner_username"] == "alice"

    # Original public recipe now reports variations_count == 1
    orig_detail = client.get(f"/api/recipes/{pub_id}").json()
    assert orig_detail["variations_count"] == 1
    print("[PASS] 5. Forking ('Make My Version') keeps adaptations private & tracks attribution")

    # --- Test 6: Similar public title check (ignores private recipes!) ---
    sim_pub = client.get("/api/recipes/check-similar", params={"title": "עוגת שוקולד של סבתא"}).json()
    assert any("עוגת שוקולד" in item["title"] for item in sim_pub["similar"])

    sim_priv = client.get("/api/recipes/check-similar", params={"title": "הקובה הסודי"}).json()
    assert len(sim_priv["similar"]) == 0, "Private/unlisted titles must never appear in public duplicate check"
    print("[PASS] 6. Public duplicate hint finds public matches without leaking private titles")

    # --- Test 7: Admin non-destructive unpublish ---
    unpub = client.patch(
        f"/api/admin/recipes/{pub_id}/visibility",
        headers=auth_header(admin_token),
        json={"visibility": "private"},
    )
    assert unpub.status_code == 200
    assert pub_id not in [r["id"] for r in client.get("/api/recipes").json()]
    # Alice STILL has her recipe in her personal cookbook!
    alice_after = client.get("/api/users/me/cookbook", headers=auth_header(alice_token)).json()
    assert any(r["id"] == pub_id and r["visibility"] == "private" for r in alice_after)
    print("[PASS] 7. Admin unpublish cleans Discover while preserving owner's personal recipe")

    print("\nALL 7 HYBRID COOKBOOK INTEGRATION TESTS PASSED!")


if __name__ == "__main__":
    run_tests()
