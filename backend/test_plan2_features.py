"""End-to-end integration tests for Plan 2 features:
- Password reset lifecycle
- Community recipe reporting & admin resolution
- Full user cookbook JSON export
- Dynamic feature flags & anonymous funnel analytics
- SEO (robots.txt, sitemap.xml) & schema.org/Recipe JSON-LD
"""
import os
import sys
import tempfile
from urllib.parse import parse_qs, urlparse

# Isolated temporary SQLite DB before importing backend modules
tmp_dir = tempfile.mkdtemp(prefix="cookbook_plan2_test_")
test_db_path = os.path.join(tmp_dir, "plan2_test.db")

os.environ["COOKBOOK_DB_URL"] = f"sqlite:///{test_db_path}"
os.environ["ADMIN_EMAILS"] = "admin@example.com"
os.environ["JWT_SECRET_KEY"] = "plan2-test-secret-key"

BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from fastapi.testclient import TestClient  # noqa: E402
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


def run_tests():
    client = TestClient(main.app)

    alice_token = register_and_login(client, "alice")
    bob_token = register_and_login(client, "bob")
    admin_token = register_and_login(client, "admin")

    # --- Test 1: Password Reset Lifecycle ---
    sent_emails = []
    original_sender = main.send_password_reset_email

    def fake_send_email(to_email: str, reset_url: str, recipient_name: str = ""):
        sent_emails.append((to_email, reset_url, recipient_name))
        return "test-spy"

    main.send_password_reset_email = fake_send_email
    try:
        # Unknown email still returns generic 200 without sending email
        unknown_res = client.post("/api/auth/forgot-password", json={"email": "nobody@example.com"})
        assert unknown_res.status_code == 200, unknown_res.text
        assert len(sent_emails) == 0

        # Known email triggers reset link
        known_res = client.post("/api/auth/forgot-password", json={"email": "alice@example.com"})
        assert known_res.status_code == 200, known_res.text
        assert len(sent_emails) == 1
        reset_url = sent_emails[0][1]
        parsed_qs = parse_qs(urlparse(reset_url).query)
        reset_token = parsed_qs["reset_token"][0]
        assert len(reset_token) >= 20

        # Reset password succeeds
        reset_res = client.post(
            "/api/auth/reset-password",
            json={"token": reset_token, "new_password": "NewPassword99!"},
        )
        assert reset_res.status_code == 200, reset_res.text

        # Old password fails, new password succeeds
        old_login = client.post("/api/login", json={"identifier": "alice@example.com", "password": "Pass1234!"})
        assert old_login.status_code == 401
        new_login = client.post("/api/login", json={"identifier": "alice@example.com", "password": "NewPassword99!"})
        assert new_login.status_code == 200, new_login.text
        alice_token = new_login.json()["access_token"]

        # Reusing the same token must fail
        reuse_res = client.post(
            "/api/auth/reset-password",
            json={"token": reset_token, "new_password": "AnotherPass1!"},
        )
        assert reuse_res.status_code == 400
    finally:
        main.send_password_reset_email = original_sender
    print("[PASS] 1. Password reset lifecycle (forgot, reset, single-use invalidation)")

    # --- Test 2: Community Recipe Reporting & Admin Resolution ---
    create_res = client.post(
        "/api/recipes",
        headers=auth_header(alice_token),
        json={
            "title": "שקשוקה חריפה של אליס",
            "category": "ארוחות בוקר",
            "request_public": True,
            "ingredients": [{"item": "עגבניות", "weight_or_quantity": "4 יחידות"}],
            "instructions": ["לבשל עגבניות", "להוסיף ביצים"],
        },
    )
    assert create_res.status_code == 200, create_res.text
    pub_recipe_id = create_res.json()["recipe_id"]

    # Admin approves it to public
    approve_res = client.post(
        f"/api/admin/recipes/{pub_recipe_id}/review",
        headers=auth_header(admin_token),
        json={"action": "approve"},
    )
    assert approve_res.status_code == 200, approve_res.text

    # Self-report must fail
    self_rep = client.post(
        f"/api/recipes/{pub_recipe_id}/report",
        headers=auth_header(alice_token),
        json={"reason": "בדיקה עצמית"},
    )
    assert self_rep.status_code == 400

    # Bob reports Alice's public recipe
    bob_rep = client.post(
        f"/api/recipes/{pub_recipe_id}/report",
        headers=auth_header(bob_token),
        json={"reason": "מתכון כפול או לא תקין"},
    )
    assert bob_rep.status_code == 200, bob_rep.text
    report_id = bob_rep.json()["report_id"]

    # Duplicate open report by Bob must fail
    dup_rep = client.post(
        f"/api/recipes/{pub_recipe_id}/report",
        headers=auth_header(bob_token),
        json={"reason": "דיווח כפול"},
    )
    assert dup_rep.status_code == 400

    # Admin sees open report
    admin_reps = client.get("/api/admin/reports", headers=auth_header(admin_token))
    assert admin_reps.status_code == 200
    assert admin_reps.json()["total"] == 1
    assert admin_reps.json()["reports"][0]["id"] == report_id

    # Admin unpublishes recipe via report resolution
    resolve_res = client.post(
        f"/api/admin/reports/{report_id}/resolve",
        headers=auth_header(admin_token),
        json={"action": "unpublish"},
    )
    assert resolve_res.status_code == 200, resolve_res.text

    # Report queue is now empty and recipe is private again
    assert client.get("/api/admin/reports", headers=auth_header(admin_token)).json()["total"] == 0
    rec_check = client.get(f"/api/recipes/{pub_recipe_id}", headers=auth_header(alice_token))
    assert rec_check.json()["visibility"] == "private"
    print("[PASS] 2. Community recipe reporting & admin unpublish resolution")

    # --- Test 3: Full User Cookbook Export ---
    # Create a public recipe by Bob and have Alice save it
    bob_rec_res = client.post(
        "/api/recipes",
        headers=auth_header(bob_token),
        json={
            "title": "חומוס ביתי של בוב",
            "category": "סלטים ותוספות",
            "request_public": True,
            "ingredients": [{"item": "גרגירי חומוס", "weight_or_quantity": "500 גרם"}],
            "instructions": ["להשרות לילה", "לבשל ולטחון עם טחינה"],
        },
    )
    assert bob_rec_res.status_code == 200, bob_rec_res.text
    bob_pub_id = bob_rec_res.json()["recipe_id"]
    assert (
        client.post(
            f"/api/admin/recipes/{bob_pub_id}/review",
            headers=auth_header(admin_token),
            json={"action": "approve"},
        ).status_code
        == 200
    )
    assert (
        client.post(f"/api/recipes/{bob_pub_id}/save", headers=auth_header(alice_token)).status_code == 200
    )

    export_res = client.get("/api/users/me/export", headers=auth_header(alice_token))
    assert export_res.status_code == 200, export_res.text
    export_data = export_res.json()
    assert export_data["user"]["email"] == "alice@example.com"
    assert len(export_data["owned_recipes"]) == 1
    assert export_data["owned_recipes"][0]["title"] == "שקשוקה חריפה של אליס"
    assert len(export_data["owned_recipes"][0]["ingredients"]) == 1
    assert len(export_data["saved_recipes"]) == 1
    assert export_data["saved_recipes"][0]["id"] == bob_pub_id
    print("[PASS] 3. User cookbook JSON export (owned + saved recipes)")

    # --- Test 4: Feature Flags & Anonymous Analytics ---
    pub_flags = client.get("/api/config/flags")
    assert pub_flags.status_code == 200
    flags_map = pub_flags.json()
    assert flags_map["ai_scanning_enabled"] is True
    assert flags_map["public_requests_enabled"] is True
    assert flags_map["registration_enabled"] is True

    # Disable registration -> POST /api/register returns 503
    assert (
        client.patch(
            "/api/admin/flags/registration_enabled",
            headers=auth_header(admin_token),
            json={"enabled": False},
        ).status_code
        == 200
    )
    blocked_reg = client.post(
        "/api/register",
        json={
            "email": "charlie@example.com",
            "password": "Pass1234!",
            "first_name": "צארלי",
            "last_name": "טסט",
        },
    )
    assert blocked_reg.status_code == 503
    # Re-enable registration
    assert (
        client.patch(
            "/api/admin/flags/registration_enabled",
            headers=auth_header(admin_token),
            json={"enabled": True},
        ).status_code
        == 200
    )

    # Disable AI scanning -> POST /api/upload-scan returns 503
    assert (
        client.patch(
            "/api/admin/flags/ai_scanning_enabled",
            headers=auth_header(admin_token),
            json={"enabled": False},
        ).status_code
        == 200
    )
    blocked_scan = client.post(
        "/api/upload-scan",
        headers=auth_header(alice_token),
        files={"file": ("test.png", b"\x89PNG\r\n\x1a\n", "image/png")},
    )
    assert blocked_scan.status_code == 503, blocked_scan.text
    assert (
        client.patch(
            "/api/admin/flags/ai_scanning_enabled",
            headers=auth_header(admin_token),
            json={"enabled": True},
        ).status_code
        == 200
    )

    # Disable public requests -> POST /api/recipes/{id}/public-request returns 503
    assert (
        client.patch(
            "/api/admin/flags/public_requests_enabled",
            headers=auth_header(admin_token),
            json={"enabled": False},
        ).status_code
        == 200
    )
    blocked_pub_req = client.post(
        f"/api/recipes/{pub_recipe_id}/public-request",
        headers=auth_header(alice_token),
    )
    assert blocked_pub_req.status_code == 503
    assert (
        client.patch(
            "/api/admin/flags/public_requests_enabled",
            headers=auth_header(admin_token),
            json={"enabled": True},
        ).status_code
        == 200
    )

    # Analytics endpoint
    analytics_res = client.get("/api/admin/analytics", headers=auth_header(admin_token))
    assert analytics_res.status_code == 200, analytics_res.text
    analytics = analytics_res.json()
    assert analytics["totals"]["users"] == 3
    assert analytics["totals"]["recipes"] == 2
    assert analytics["totals"]["public_recipes"] == 1
    assert analytics["last_7_days"]["recipe_created"] >= 2
    assert analytics["last_7_days"]["public_requested"] >= 2
    print("[PASS] 4. Dynamic feature flags & anonymous funnel analytics")

    # --- Test 5: SEO (robots.txt, sitemap.xml) & JSON-LD Recipe Schema ---
    robots_res = client.get("/robots.txt")
    assert robots_res.status_code == 200
    assert "Sitemap:" in robots_res.text
    assert "Disallow: /api/" in robots_res.text

    sitemap_res = client.get("/sitemap.xml")
    assert sitemap_res.status_code == 200
    assert "<loc>http://testserver/</loc>" in sitemap_res.text
    assert "/views/index.html</loc>" not in sitemap_res.text
    assert f"view-recipe.html?id={bob_pub_id}" in sitemap_res.text
    assert f"view-recipe.html?id={pub_recipe_id}" not in sitemap_res.text  # private recipe excluded

    # Public recipe HTML includes schema.org/Recipe JSON-LD, meta description, canonical, AND SSR body
    pub_html = client.get(f"/views/view-recipe.html?id={bob_pub_id}")
    assert pub_html.status_code == 200
    assert 'application/ld+json' in pub_html.text
    assert '"@type": "Recipe"' in pub_html.text
    assert '<meta name="description"' in pub_html.text
    assert f'<link rel="canonical" href="http://testserver/views/view-recipe.html?id={bob_pub_id}">' in pub_html.text
    assert "חומוס ביתי של בוב" in pub_html.text
    assert "גרגירי חומוס" in pub_html.text
    assert "להשרות לילה" in pub_html.text
    assert "טוען..." not in pub_html.text
    assert "שלום משתמש" not in pub_html.text
    assert '<footer class="site-a11y-footer"' in pub_html.text

    # Private recipe HTML must NOT leak title, ingredients, instructions, or JSON-LD
    priv_html = client.get(f"/views/view-recipe.html?id={pub_recipe_id}")
    assert priv_html.status_code == 200
    assert 'application/ld+json' not in priv_html.text
    assert "שקשוקה חריפה של אליס" not in priv_html.text
    assert "עגבניות" not in priv_html.text
    print("[PASS] 5. SEO (robots.txt, sitemap.xml), SSR public recipe body & privacy-safe JSON-LD")

    # --- Test 6: Canonical root / home SSR, 301 from /views/index.html, zero placeholders, static footer ---
    legacy_idx = client.get("/views/index.html", follow_redirects=False)
    assert legacy_idx.status_code == 301
    assert legacy_idx.headers["location"] == "/"

    root_html = client.get("/")
    assert root_html.status_code == 200
    assert '<link rel="canonical" href="http://testserver/">' in root_html.text
    for forbidden in ("שלום משתמש", "טוען מתכונים...", "שם קטגוריה"):
        assert forbidden not in root_html.text, f"Found placeholder in static home HTML: {forbidden}"
    assert "חומוס ביתי של בוב" in root_html.text
    assert "שקשוקה חריפה של אליס" not in root_html.text  # private recipe must not appear
    assert '<footer class="site-a11y-footer"' in root_html.text
    assert "/views/privacy.html" in root_html.text
    assert "/views/terms.html" in root_html.text
    assert "/views/accessibility.html" in root_html.text
    assert "mailto:" not in root_html.text
    print("[PASS] 6. Canonical / home SSR, 301 from /views/index.html, zero placeholders & static legal footer")

    print("\nAll Plan 2 feature tests passed!")


if __name__ == "__main__":
    run_tests()
