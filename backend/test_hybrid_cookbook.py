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

    # --- Test 5: Direct public upload blocked; Public Request -> Reject -> Re-request -> Approve -> Fork ---
    direct_pub = client.post(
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
    assert direct_pub.status_code == 403, "Direct public upload must be blocked (403)"
    assert (
        client.patch(
            f"/api/recipes/{priv_id}/visibility",
            headers=auth_header(alice_token),
            json={"visibility": "public"},
        ).status_code
        == 403
    ), "Direct user PATCH to public must be blocked (403)"

    # Alice uploads a private recipe with request_public=True
    alice_req = client.post(
        "/api/recipes",
        headers=auth_header(alice_token),
        json={
            "title": "שקשוקה ירוקה",
            "category": "שונות",
            "request_public": True,
            "ingredients": [{"item": "תרד", "weight_or_quantity": "חבילה"}],
            "instructions": ["לאדות תרד", "להוסיף ביצים"],
        },
    )
    assert alice_req.status_code == 200, alice_req.text
    pub_id = alice_req.json()["recipe_id"]
    assert alice_req.json()["visibility"] == "private"
    assert alice_req.json()["public_request_status"] == "pending"

    # Must NOT appear in public feeds while pending
    assert pub_id not in [r["id"] for r in client.get("/api/recipes").json()]

    # Non-admin cannot access admin review endpoints
    assert client.get("/api/admin/public-requests", headers=auth_header(alice_token)).status_code == 403
    assert (
        client.post(
            f"/api/admin/recipes/{pub_id}/review",
            headers=auth_header(alice_token),
            json={"action": "approve"},
        ).status_code
        == 403
    )

    # Admin sees pending request in review queue
    queue_res = client.get("/api/admin/public-requests", headers=auth_header(admin_token))
    assert queue_res.status_code == 200
    assert any(item["id"] == pub_id for item in queue_res.json()["requests"])

    # Admin rejects with feedback note
    rej_res = client.post(
        f"/api/admin/recipes/{pub_id}/review",
        headers=auth_header(admin_token),
        json={"action": "reject", "note": "נא לציין כמה ביצים במתכון"},
    )
    assert rej_res.status_code == 200
    assert rej_res.json()["visibility"] == "private"
    assert rej_res.json()["public_request_status"] == "rejected"
    assert pub_id not in [r["id"] for r in client.get("/api/recipes").json()]

    # Alice sees rejection status & note on her recipe, then re-requests publication
    alice_view_rej = client.get(f"/api/recipes/{pub_id}", headers=auth_header(alice_token)).json()
    assert alice_view_rej["public_request_status"] == "rejected"
    assert alice_view_rej["public_review_note"] == "נא לציין כמה ביצים במתכון"

    rereq_res = client.post(f"/api/recipes/{pub_id}/public-request", headers=auth_header(alice_token))
    assert rereq_res.status_code == 200
    assert rereq_res.json()["public_request_status"] == "pending"

    # Admin approves and adjusts category to 'ארוחת בוקר'
    app_res = client.post(
        f"/api/admin/recipes/{pub_id}/review",
        headers=auth_header(admin_token),
        json={"action": "approve", "category": "ארוחת בוקר"},
    )
    assert app_res.status_code == 200
    assert app_res.json()["visibility"] == "public"
    assert app_res.json()["public_request_status"] == "approved"
    assert app_res.json()["category"] == "ארוחת בוקר"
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

    # Non-admin editing an approved public recipe moves it back to pending re-approval
    edit_pub = client.put(
        f"/api/recipes/{pub_id}",
        headers=auth_header(alice_token),
        json={
            "title": "שקשוקה ירוקה משודרגת",
            "category": "ארוחת בוקר",
            "request_public": True,
            "ingredients": [{"item": "תרד", "weight_or_quantity": "חבילה"}, {"item": "ביצים", "weight_or_quantity": "4"}],
            "instructions": ["לאדות תרד", "להוסיף 4 ביצים"],
        },
    )
    assert edit_pub.status_code == 200
    assert edit_pub.json()["reapproval_required"] is True
    assert edit_pub.json()["visibility"] == "private"
    assert edit_pub.json()["public_request_status"] == "pending"
    assert pub_id not in [r["id"] for r in client.get("/api/recipes").json()]

    # Admin re-approves after edit
    reapp = client.post(
        f"/api/admin/recipes/{pub_id}/review",
        headers=auth_header(admin_token),
        json={"action": "approve"},
    )
    assert reapp.status_code == 200
    assert pub_id in [r["id"] for r in client.get("/api/recipes").json()]
    print("[PASS] 5. Public request workflow (block direct public -> pending -> reject -> re-request -> approve -> edit re-approval -> fork)")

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

    # --- Test 8: File-based dish image persistence (/uploads/dishes/) & privacy-safe OG meta tags ---
    tiny_png_b64 = (
        "data:image/png;base64,"
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII="
    )
    img_recipe_res = client.post(
        "/api/recipes",
        headers=auth_header(alice_token),
        json={
            "title": "פסטה שמנת פטריות סודית",
            "category": "פסטה",
            "request_public": True,
            "image_url": tiny_png_b64,
            "ingredients": [{"item": "פסטה", "weight_or_quantity": "500 גרם"}],
            "instructions": ["לבשל פסטה ולהוסיף רוטב"],
        },
    )
    assert img_recipe_res.status_code == 200, img_recipe_res.text
    img_recipe_id = img_recipe_res.json()["recipe_id"]

    # Stored as lightweight file URL, NOT raw base64, and served with HTTP 200
    img_detail = client.get(f"/api/recipes/{img_recipe_id}", headers=auth_header(alice_token)).json()
    saved_img_url = img_detail["image_url"]
    assert saved_img_url and saved_img_url.startswith("/uploads/dishes/") and saved_img_url.endswith(".png"), saved_img_url
    assert client.get(saved_img_url).status_code == 200

    # Private recipe must NEVER leak its title or image into OG meta tags
    og_priv = client.get(f"/views/view-recipe.html?id={img_recipe_id}")
    assert og_priv.status_code == 200
    assert "פסטה שמנת פטריות סודית" not in og_priv.text
    assert saved_img_url not in og_priv.text

    # Unlisted recipe leaks OG ONLY with valid ?share= token
    og_unlisted_no_tok = client.get(f"/views/view-recipe.html?id={priv_id}")
    assert "הקובה הסודי של סבתא" not in og_unlisted_no_tok.text
    og_unlisted_ok = client.get(f"/views/view-recipe.html?id={priv_id}&share={share_token}")
    assert og_unlisted_ok.status_code == 200 and "הקובה הסודי של סבתא" in og_unlisted_ok.text

    # Once admin approves, public recipe injects title & /uploads/dishes/... image into OG tags
    assert (
        client.post(
            f"/api/admin/recipes/{img_recipe_id}/review",
            headers=auth_header(admin_token),
            json={"action": "approve"},
        ).status_code
        == 200
    )
    og_pub = client.get(f"/views/view-recipe.html?id={img_recipe_id}")
    assert og_pub.status_code == 200
    assert "פסטה שמנת פטריות סודית" in og_pub.text
    assert saved_img_url in og_pub.text

    # Clean up test uploaded file via recipe deletion
    assert client.delete(f"/api/recipes/{img_recipe_id}", headers=auth_header(alice_token)).status_code == 200
    print("[PASS] 8. Dish photo file storage (/uploads/dishes/) & privacy-safe dynamic OG meta tags")

    print("\nALL 8 HYBRID COOKBOOK INTEGRATION TESTS PASSED!")


if __name__ == "__main__":
    run_tests()
