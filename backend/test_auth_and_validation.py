"""End-to-end tests for Auth, Google Sign-In, Legacy User Onboarding, Kitchen Names & Validation."""
import os
import sqlite3
import sys
import tempfile
from unittest.mock import patch

# Isolated temporary legacy DB before importing backend modules
tmp_dir = tempfile.mkdtemp(prefix="cookbook_auth_test_")
test_db_path = os.path.join(tmp_dir, "auth_test.db")

BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

os.environ["COOKBOOK_DB_URL"] = f"sqlite:///{test_db_path}"
os.environ["ADMIN_EMAILS"] = "matan.admin@gmail.com"
os.environ["GOOGLE_CLIENT_ID"] = "mock-google-client-id.apps.googleusercontent.com"

import auth  # noqa: E402

# Seed a legacy pre-Phase-2 database containing 'matan' (admin) and 'איילת אשכנזי' with a recipe
ayelet_pw_hash = auth.get_password_hash("AyeletLegacy1!")
matan_pw_hash = auth.get_password_hash("MatanLegacy1!")

seed_conn = sqlite3.connect(test_db_path)
seed_conn.executescript(
    f"""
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
    INSERT INTO users (id, username, hashed_password, is_admin) VALUES (1, 'matan', '{matan_pw_hash}', 1);
    INSERT INTO users (id, username, hashed_password, is_admin) VALUES (5, 'איילת אשכנזי', '{ayelet_pw_hash}', 0);
    INSERT INTO recipes (id, title, category, owner_id, views) VALUES (10, 'החלה של איילת', 'מאפים ולחמים', 5, 15);
    INSERT INTO ingredients (item, amount, recipe_id) VALUES ('קמח', '1 ק״ג', 10);
    INSERT INTO instructions (step_number, instruction_text, recipe_id) VALUES (1, 'ללוש ולהתפיח', 10);
    """
)
seed_conn.commit()
seed_conn.close()

from fastapi.testclient import TestClient  # noqa: E402
import main  # noqa: E402

os.environ["ADMIN_EMAILS"] = "matan.admin@gmail.com"
os.environ["GOOGLE_CLIENT_ID"] = "mock-google-client-id.apps.googleusercontent.com"


def bearer(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def run_tests():
    client = TestClient(main.app)
    main.AUTH_RATE_BUCKETS.clear()

    # --- Test 1: Legacy user 'איילת אשכנזי' logs in & upgrades her account seamlessly ---
    ayelet_login = client.post(
        "/api/login",
        json={"identifier": "איילת אשכנזי", "password": "AyeletLegacy1!"},
    )
    assert ayelet_login.status_code == 200, ayelet_login.text
    ayelet_data = ayelet_login.json()
    assert ayelet_data["first_name"] == "איילת"
    assert ayelet_data["last_name"] == "אשכנזי"
    assert ayelet_data["public_name"] == "איילת אשכנזי"
    assert ayelet_data["needs_account_setup"] is True
    ayelet_token = ayelet_data["access_token"]

    # Ayelet links her Google account on the Profile page -> keeps her existing recipe #10!
    with patch.object(
        auth,
        "verify_google_token",
        return_value={
            "google_id": "google-sub-ayelet-555",
            "email": "ayelet@gmail.com",
            "first_name": "איילת",
            "last_name": "אשכנזי",
            "avatar_url": "https://example.com/ayelet.jpg",
        },
    ):
        link_res = client.post(
            "/api/users/me/link-google",
            headers=bearer(ayelet_token),
            json={"credential": "fake-google-jwt"},
        )
        assert link_res.status_code == 200, link_res.text
        assert link_res.json()["email"] == "ayelet@gmail.com"
        assert link_res.json()["needs_account_setup"] is False

    # Ayelet's existing recipe is still hers in her cookbook
    ayelet_cookbook = client.get("/api/users/me/cookbook", headers=bearer(ayelet_token)).json()
    assert any(r["id"] == 10 and r["is_mine"] is True for r in ayelet_cookbook)
    print("[PASS] 1. Legacy account ('איילת אשכנזי') migration, login & 1-click Google upgrade preserving recipes")

    # --- Test 2: Strict signup validation & hidden email / Kitchen Name attribution ---
    # Invalid email rejected
    assert (
        client.post(
            "/api/register",
            json={
                "email": "not-an-email",
                "password": "ValidPassword1!",
                "first_name": "דנה",
                "last_name": "כהן",
            },
        ).status_code
        == 400
    )
    # Short password rejected
    assert (
        client.post(
            "/api/register",
            json={
                "email": "dana@gmail.com",
                "password": "short",
                "first_name": "דנה",
                "last_name": "כהן",
            },
        ).status_code
        == 400
    )
    # Missing surname rejected
    assert (
        client.post(
            "/api/register",
            json={
                "email": "dana@gmail.com",
                "password": "ValidPassword1!",
                "first_name": "דנה",
                "last_name": "כ",
            },
        ).status_code
        == 400
    )

    # Valid registration with Kitchen Name
    dana_reg = client.post(
        "/api/register",
        json={
            "email": "Dana.Chef@Gmail.com ",
            "password": "ValidPassword1!",
            "first_name": "דנה",
            "last_name": "כהן",
            "display_name": "המטבח של דנה",
        },
    )
    assert dana_reg.status_code == 200, dana_reg.text
    dana_auth = dana_reg.json()
    assert dana_auth["email"] == "dana.chef@gmail.com"
    assert dana_auth["public_name"] == "המטבח של דנה"
    assert dana_auth["greeting_name"] == "דנה"
    dana_token = dana_auth["access_token"]

    # Duplicate email (case-insensitive) rejected
    assert (
        client.post(
            "/api/register",
            json={
                "email": "dana.chef@gmail.com",
                "password": "ValidPassword1!",
                "first_name": "דנה",
                "last_name": "כהן",
            },
        ).status_code
        == 400
    )

    # Dana uploads a recipe requesting public publication, Admin approves -> attributed to 'המטבח של דנה', NEVER 'dana.chef@gmail.com'
    dana_recipe = client.post(
        "/api/recipes",
        headers=bearer(dana_token),
        json={
            "title": "עוגת גבינה אפויה",
            "category": "עוגות ועוגיות",
            "request_public": True,
            "ingredients": [{"item": "גבינה לבנה", "weight_or_quantity": "750 גרם"}],
            "instructions": ["לערבב ולאפות שעה"],
        },
    )
    assert dana_recipe.status_code == 200, dana_recipe.text
    dana_recipe_id = dana_recipe.json()["recipe_id"]

    admin_login_early = client.post(
        "/api/login",
        json={"identifier": "matan", "password": "MatanLegacy1!"},
    )
    assert admin_login_early.status_code == 200
    admin_token_early = admin_login_early.json()["access_token"]
    approve_dana = client.post(
        f"/api/admin/recipes/{dana_recipe_id}/review",
        headers=bearer(admin_token_early),
        json={"action": "approve"},
    )
    assert approve_dana.status_code == 200

    pub_recipe = client.get(f"/api/recipes/{dana_recipe_id}").json()
    assert pub_recipe["owner_username"] == "המטבח של דנה"
    assert "gmail.com" not in str(pub_recipe)

    # Dana clears Kitchen Name in Profile -> falls back to 'דנה כהן'
    prof_upd = client.put(
        "/api/users/me",
        headers=bearer(dana_token),
        json={
            "first_name": "דנה",
            "last_name": "כהן",
            "display_name": "",
            "email": "dana.chef@gmail.com",
        },
    )
    assert prof_upd.status_code == 200
    assert client.get(f"/api/recipes/{dana_recipe_id}").json()["owner_username"] == "דנה כהן"
    print("[PASS] 2. Signup validation, Kitchen Name / Full Name attribution & zero email leakage")

    # --- Test 3: Google Sign-In (brand-new Google user + automatic account linking by email) ---
    main.AUTH_RATE_BUCKETS.clear()

    # 3a. Brand-new Google user
    with patch.object(
        auth,
        "verify_google_token",
        return_value={
            "google_id": "google-new-999",
            "email": "yossi@gmail.com",
            "first_name": "יוסי",
            "last_name": "לוי",
            "avatar_url": "https://example.com/yossi.png",
        },
    ):
        g_new = client.post("/api/auth/google", json={"credential": "mock-token-yossi"})
        assert g_new.status_code == 200, g_new.text
        assert g_new.json()["public_name"] == "יוסי לוי"
        assert g_new.json()["auth_provider"] == "google"

    # 3b. Existing email user (Dana) clicks custom "התחברות עם גוגל!" button (access_token) -> links to same user_id!
    with patch.object(
        auth,
        "verify_google_access_token",
        return_value={
            "google_id": "google-dana-777",
            "email": "dana.chef@gmail.com",
            "first_name": "דנה",
            "last_name": "כהן",
            "avatar_url": "https://example.com/dana.png",
        },
    ):
        g_link = client.post("/api/auth/google", json={"access_token": "mock-oauth2-access-token-dana"})
        assert g_link.status_code == 200, g_link.text
        assert g_link.json()["user_id"] == dana_auth["user_id"]
        assert g_link.json()["auth_provider"] == "google+password"
    print("[PASS] 3. Google Sign-In for new users & automatic email account linking")

    # --- Test 4: Recipe payload validation ---
    # Empty ingredients rejected
    assert (
        client.post(
            "/api/recipes",
            headers=bearer(dana_token),
            json={
                "title": "מתכון ריק",
                "category": "סלטים",
                "ingredients": [],
                "instructions": ["לחתוך"],
            },
        ).status_code
        == 400
    )
    # Empty instructions rejected
    assert (
        client.post(
            "/api/recipes",
            headers=bearer(dana_token),
            json={
                "title": "מתכון בלי הוראות",
                "category": "סלטים",
                "ingredients": [{"item": "מלפפון", "weight_or_quantity": "2"}],
                "instructions": ["   "],
            },
        ).status_code
        == 400
    )
    print("[PASS] 4. Server-side recipe payload validation")

    # --- Test 5: Admin account suspension & reactivation ---
    admin_login = client.post(
        "/api/login",
        json={"identifier": "matan", "password": "MatanLegacy1!"},
    )
    assert admin_login.status_code == 200
    admin_token = admin_login.json()["access_token"]

    suspend_res = client.patch(
        f"/api/admin/users/{dana_auth['user_id']}/active",
        headers=bearer(admin_token),
        json={"is_active": False},
    )
    assert suspend_res.status_code == 200

    # Suspended user token is rejected immediately & password login blocked with 403
    assert client.get("/api/users/me", headers=bearer(dana_token)).status_code == 403
    assert (
        client.post(
            "/api/login",
            json={"identifier": "dana.chef@gmail.com", "password": "ValidPassword1!"},
        ).status_code
        == 403
    )

    # Reactivate Dana -> access restored
    client.patch(
        f"/api/admin/users/{dana_auth['user_id']}/active",
        headers=bearer(admin_token),
        json={"is_active": True},
    )
    assert client.get("/api/users/me", headers=bearer(dana_token)).status_code == 200
    print("[PASS] 5. Non-destructive admin user suspension & reactivation")

    # --- Test 6: Per-IP auth rate limiting ---
    main.AUTH_RATE_BUCKETS.clear()
    hit_429 = False
    for _ in range(main.MAX_AUTH_ATTEMPTS_PER_WINDOW + 2):
        r = client.post("/api/login", json={"identifier": "nobody@example.com", "password": "wrong"})
        if r.status_code == 429:
            hit_429 = True
            break
    assert hit_429, "Expected 429 rate-limit response after exceeding login attempts threshold"
    print("[PASS] 6. Per-IP auth rate limiting blocks brute-force bursts")

    # --- Test 7: Health endpoint, legal pages & branded 404 ---
    health = client.get("/api/health")
    assert health.status_code == 200 and health.json()["status"] == "ok", health.text
    for page in ("/views/privacy.html", "/views/terms.html", "/views/accessibility.html"):
        pr = client.get(page)
        assert pr.status_code == 200, f"Expected 200 on {page}"
    nf_web = client.get("/this-page-does-not-exist")
    assert nf_web.status_code == 404 and "העמוד שחיפשת לא נמצא" in nf_web.text
    nf_api = client.get("/api/nonexistent-endpoint")
    assert nf_api.status_code == 404 and "detail" in nf_api.json()
    print("[PASS] 7. /api/health, legal pages & branded 404 handler")

    # --- Test 8: Image payload validation (blocks SVG XSS & oversized data URIs) ---
    svg_res = client.post(
        "/api/recipes",
        headers=bearer(dana_token),
        json={
            "title": "בדיקת תמונה",
            "category": "סלטים",
            "image_url": "data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+",
            "ingredients": [{"item": "מלפפון", "weight_or_quantity": "1"}],
            "instructions": ["לחתוך"],
        },
    )
    assert svg_res.status_code == 400, f"Expected SVG image_url rejected with 400, got {svg_res.status_code}"

    big_res = client.post(
        "/api/recipes",
        headers=bearer(dana_token),
        json={
            "title": "תמונה ענקית",
            "category": "סלטים",
            "image_url": "data:image/jpeg;base64," + ("A" * (main.MAX_IMAGE_URL_CHARS + 10)),
            "ingredients": [{"item": "מלפפון", "weight_or_quantity": "1"}],
            "instructions": ["לחתוך"],
        },
    )
    assert big_res.status_code == 413, f"Expected oversized image_url rejected with 413, got {big_res.status_code}"
    print("[PASS] 8. Dish image_url blocks SVG XSS and oversized payloads")

    # --- Test 9: AI Scan endpoint rate limiting ---
    main.SCAN_MIN_BUCKETS.clear()
    main.SCAN_DAY_BUCKETS.clear()
    with patch.object(
        main,
        "process_recipe_image",
        return_value={"title": "סלט", "category": "סלטים", "ingredients": [], "instructions": []},
    ):
        hit_scan_429 = False
        for _ in range(main.MAX_SCANS_PER_MIN + 2):
            sr = client.post(
                "/api/upload-scan",
                headers=bearer(dana_token),
                files={"file": ("recipe.jpg", b"\xff\xd8\xff\xe0fakejpeg", "image/jpeg")},
            )
            if sr.status_code == 429:
                hit_scan_429 = True
                break
            assert sr.status_code == 200, sr.text
        assert hit_scan_429, "Expected 429 rate-limit response on /api/upload-scan burst"
    print("[PASS] 9. AI scan rate limiter blocks per-minute bursts")

    # --- Test 10: In-app account & data deletion (DELETE /api/users/me) ---
    # Admin self-deletion blocked
    assert (
        client.request(
            "DELETE",
            "/api/users/me",
            headers=bearer(admin_token),
            json={"confirm_delete": True, "password": "MatanLegacy1!"},
        ).status_code
        == 403
    )
    # Wrong password rejected
    assert (
        client.request(
            "DELETE",
            "/api/users/me",
            headers=bearer(dana_token),
            json={"confirm_delete": True, "password": "WrongPassword!"},
        ).status_code
        == 400
    )
    # Correct password permanently deletes account & recipes
    del_me = client.request(
        "DELETE",
        "/api/users/me",
        headers=bearer(dana_token),
        json={"confirm_delete": True, "password": "ValidPassword1!"},
    )
    assert del_me.status_code == 200, del_me.text
    assert client.get("/api/users/me", headers=bearer(dana_token)).status_code == 401
    assert client.get(f"/api/recipes/{dana_recipe_id}").status_code == 404
    print("[PASS] 10. In-app account deletion removes user + recipes cleanly")

    print("\nALL 10 AUTH, SECURITY, VALIDATION & ACCOUNT DELETION TESTS PASSED!")


if __name__ == "__main__":
    run_tests()
