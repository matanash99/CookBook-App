from datetime import datetime, timedelta
import logging
import os
from typing import Optional

from dotenv import load_dotenv
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token as google_id_token
import jwt
from passlib.context import CryptContext
import requests as http_requests

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
load_dotenv(os.path.join(BASE_DIR, ".env"))

DEFAULT_INSECURE_SECRET = "super-secret-recipe-key-change-in-production"
SECRET_KEY = os.getenv("JWT_SECRET_KEY", DEFAULT_INSECURE_SECRET)
if SECRET_KEY == DEFAULT_INSECURE_SECRET:
    logging.getLogger("cookbook.auth").warning(
        "JWT_SECRET_KEY is using the default fallback value. Set a strong random JWT_SECRET_KEY in backend/.env."
    )
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = int(os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES", str(60 * 24 * 7)))

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")


def get_google_client_id() -> str:
    return os.getenv("GOOGLE_CLIENT_ID", "").strip()


def get_admin_emails() -> set[str]:
    raw = os.getenv("ADMIN_EMAILS", "")
    return {item.strip().lower() for item in raw.split(",") if item.strip()}


def is_configured_admin_email(email: Optional[str]) -> bool:
    if not email:
        return False
    return email.strip().lower() in get_admin_emails()


def verify_password(plain_password: str, hashed_password: Optional[str]) -> bool:
    if not hashed_password:
        return False
    return pwd_context.verify(plain_password, hashed_password)


def get_password_hash(password: str) -> str:
    return pwd_context.hash(password)


def create_access_token(data: dict) -> str:
    to_encode = data.copy()
    expire = datetime.utcnow() + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    to_encode.update({"exp": expire})
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)


def verify_google_token(credential: str) -> dict:
    """Verify a Google Identity Services ID token and return normalized user claims."""
    client_id = get_google_client_id()
    if not client_id:
        raise RuntimeError("GOOGLE_CLIENT_ID is not configured on the server")

    idinfo = google_id_token.verify_oauth2_token(
        credential,
        google_requests.Request(),
        client_id,
    )
    issuer = idinfo.get("iss")
    if issuer not in ("accounts.google.com", "https://accounts.google.com"):
        raise ValueError("Invalid Google token issuer")
    if not idinfo.get("email") or not idinfo.get("email_verified"):
        raise ValueError("Google account email is not verified")

    full_name = (idinfo.get("name") or "").strip()
    given_name = (idinfo.get("given_name") or "").strip()
    family_name = (idinfo.get("family_name") or "").strip()

    if not given_name and full_name:
        parts = full_name.split(None, 1)
        given_name = parts[0]
        if not family_name and len(parts) > 1:
            family_name = parts[1]

    return {
        "google_id": str(idinfo["sub"]),
        "email": idinfo["email"].strip().lower(),
        "first_name": given_name or idinfo["email"].split("@", 1)[0],
        "last_name": family_name,
        "avatar_url": idinfo.get("picture"),
    }


def verify_google_access_token(access_token: str) -> dict:
    """Verify a Google Identity Services OAuth2 access_token (used by custom-text Google buttons)."""
    client_id = get_google_client_id()
    if not client_id:
        raise RuntimeError("GOOGLE_CLIENT_ID is not configured on the server")

    # 1. Verify token audience belongs strictly to our GOOGLE_CLIENT_ID
    token_res = http_requests.get(
        "https://oauth2.googleapis.com/tokeninfo",
        params={"access_token": access_token},
        timeout=8,
    )
    if token_res.status_code != 200:
        raise ValueError("Invalid Google access token")
    token_info = token_res.json()
    if token_info.get("aud") != client_id and token_info.get("azp") != client_id:
        raise ValueError("Google token audience mismatch")

    # 2. Fetch verified user profile claims from OpenID UserInfo endpoint
    user_res = http_requests.get(
        "https://openidconnect.googleapis.com/v1/userinfo",
        headers={"Authorization": f"Bearer {access_token}"},
        timeout=8,
    )
    if user_res.status_code != 200:
        raise ValueError("Failed to fetch Google user profile")
    uinfo = user_res.json()

    email_verified = uinfo.get("email_verified") in (True, "true", "True", 1, "1")
    if not uinfo.get("email") or not email_verified:
        raise ValueError("Google account email is not verified")

    full_name = (uinfo.get("name") or "").strip()
    given_name = (uinfo.get("given_name") or "").strip()
    family_name = (uinfo.get("family_name") or "").strip()

    if not given_name and full_name:
        parts = full_name.split(None, 1)
        given_name = parts[0]
        if not family_name and len(parts) > 1:
            family_name = parts[1]

    return {
        "google_id": str(uinfo["sub"]),
        "email": uinfo["email"].strip().lower(),
        "first_name": given_name or uinfo["email"].split("@", 1)[0],
        "last_name": family_name,
        "avatar_url": uinfo.get("picture"),
    }
