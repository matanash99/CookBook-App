import base64
from collections import defaultdict, deque
from datetime import datetime, timedelta
import hashlib
import html as html_lib
import json
import logging
from fastapi import FastAPI, Depends, UploadFile, File, HTTPException, status, Request, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, RedirectResponse, Response
from fastapi.security import OAuth2PasswordBearer
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from sqlalchemy import desc, asc, func, text
from sqlalchemy.orm import Session, defer
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.base import BaseHTTPMiddleware
import jwt
import os
import re
import secrets
import threading
import time
import uuid
from typing import List, Optional

from database import (
    Base,
    engine,
    SessionLocal,
    Recipe,
    Ingredient,
    Instruction,
    User,
    PasswordResetToken,
    RecipeReport,
    FeatureFlag,
    AppEvent,
    VALID_VISIBILITIES,
    run_migrations,
)
from email_service import send_password_reset_email
from logging_config import configure_logging
from ocr_service import process_recipe_image
import auth

configure_logging()
logger = logging.getLogger("cookbook.api")

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
FRONTEND_DIR = os.path.join(BASE_DIR, "..", "frontend")
UPLOADS_DIR = os.getenv("COOKBOOK_UPLOADS_DIR", "").strip() or os.path.join(BASE_DIR, "uploads")
DISH_UPLOADS_DIR = os.path.join(UPLOADS_DIR, "dishes")
os.makedirs(DISH_UPLOADS_DIR, exist_ok=True)

Base.metadata.create_all(bind=engine)
run_migrations(engine)

app = FastAPI(title="Recipe Keeper API")

_raw_allowed_origins = os.getenv("ALLOWED_ORIGINS", "*").strip()
ALLOWED_ORIGINS = (
    ["*"]
    if _raw_allowed_origins == "*" or not _raw_allowed_origins
    else [o.strip() for o in _raw_allowed_origins.split(",") if o.strip()]
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["*"],  # Forces the phone to see all server responses
)
app.add_middleware(GZipMiddleware, minimum_size=1000)


@app.middleware("http")
async def revalidate_frontend_assets(request: Request, call_next):
    response = await call_next(request)
    if request.url.path.endswith((".js", ".css", ".html")):
        response.headers["Cache-Control"] = "no-cache"
    return response


oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/login")
optional_oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/login", auto_error=False)

# --- Sliding-Window Per-IP Auth Rate Limiter ---
AUTH_RATE_WINDOW_SECONDS = 60
MAX_AUTH_ATTEMPTS_PER_WINDOW = int(os.getenv("AUTH_RATE_LIMIT_PER_MIN", "20"))
AUTH_RATE_BUCKETS: dict[str, deque] = defaultdict(deque)

# --- Sliding-Window Per-User & Per-IP AI Scan Rate Limiter + Global Guardrails ---
SCAN_MIN_WINDOW_SECONDS = 60
SCAN_DAY_WINDOW_SECONDS = 24 * 60 * 60
MAX_SCANS_PER_MIN = int(os.getenv("SCAN_RATE_LIMIT_PER_MIN", "10"))
MAX_SCANS_PER_DAY = int(os.getenv("SCAN_RATE_LIMIT_PER_DAY", "50"))
MAX_CONCURRENT_SCANS = max(1, int(os.getenv("MAX_CONCURRENT_SCANS", "4")))
MAX_GLOBAL_SCANS_PER_DAY = max(1, int(os.getenv("MAX_GLOBAL_SCANS_PER_DAY", "500")))
SCAN_SEMAPHORE = threading.BoundedSemaphore(MAX_CONCURRENT_SCANS)
SCAN_MIN_BUCKETS: dict[str, deque] = defaultdict(deque)
SCAN_DAY_BUCKETS: dict[str, deque] = defaultdict(deque)


def check_auth_rate_limit(request: Request):
    client_ip = (request.client.host if request.client else "unknown") or "unknown"
    now = time.monotonic()
    bucket = AUTH_RATE_BUCKETS[client_ip]
    while bucket and (now - bucket[0]) > AUTH_RATE_WINDOW_SECONDS:
        bucket.popleft()
    if len(bucket) >= MAX_AUTH_ATTEMPTS_PER_WINDOW:
        raise HTTPException(
            status_code=429,
            detail="יותר מדי ניסיונות התחברות או הרשמה. נא להמתין דקה ולנסות שוב.",
        )
    bucket.append(now)


def check_scan_rate_limit(request: Request, user_id: int):
    client_ip = (request.client.host if request.client else "unknown") or "unknown"
    now = time.monotonic()
    keys = (f"uid:{user_id}", f"ip:{client_ip}")

    for key in keys:
        min_bucket = SCAN_MIN_BUCKETS[key]
        while min_bucket and (now - min_bucket[0]) > SCAN_MIN_WINDOW_SECONDS:
            min_bucket.popleft()
        if len(min_bucket) >= MAX_SCANS_PER_MIN:
            raise HTTPException(
                status_code=429,
                detail="ביצעת יותר מדי סריקות בדקה האחרונה. נא להמתין דקה ולנסות שוב.",
            )

        day_bucket = SCAN_DAY_BUCKETS[key]
        while day_bucket and (now - day_bucket[0]) > SCAN_DAY_WINDOW_SECONDS:
            day_bucket.popleft()
        if len(day_bucket) >= MAX_SCANS_PER_DAY:
            raise HTTPException(
                status_code=429,
                detail="הגעת למכסת הסריקות היומית. ניתן להמשיך להזין מתכונים ידנית או לנסות שוב מחר.",
            )

    for key in keys:
        SCAN_MIN_BUCKETS[key].append(now)
        SCAN_DAY_BUCKETS[key].append(now)


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _resolve_user_from_token(token: str, db: Session) -> Optional[User]:
    payload = jwt.decode(token, auth.SECRET_KEY, algorithms=[auth.ALGORITHM])
    uid = payload.get("uid")
    if uid is not None:
        user = db.query(User).filter(User.id == int(uid)).first()
        if user:
            return user
    sub: Optional[str] = payload.get("sub")
    if not sub:
        return None
    user = db.query(User).filter(User.username == sub).first()
    if not user:
        user = db.query(User).filter(func.lower(User.email) == sub.lower()).first()
    return user


def get_current_user(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)) -> User:
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )
    try:
        user = _resolve_user_from_token(token, db)
    except (jwt.PyJWTError, ValueError):
        raise credentials_exception
    if user is None:
        raise credentials_exception
    if not user.is_active:
        raise HTTPException(status_code=403, detail="חשבון זה הושהה על ידי מנהל המערכת")
    return user


def get_optional_current_user(
    token: Optional[str] = Depends(optional_oauth2_scheme),
    db: Session = Depends(get_db),
) -> Optional[User]:
    if not token:
        return None
    try:
        user = _resolve_user_from_token(token, db)
        if user and not user.is_active:
            return None
        return user
    except (jwt.PyJWTError, ValueError):
        return None


# --- Input Validation & Sanitization Helpers ---
EMAIL_REGEX = re.compile(r"^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]{2,}$")
CONTROL_AND_TAG_RE = re.compile(r"[<>]|[\x00-\x1f\x7f]")


def validate_email_address(raw_email: Optional[str]) -> str:
    email = (raw_email or "").strip().lower()
    if not email or len(email) > 120 or not EMAIL_REGEX.match(email):
        raise HTTPException(status_code=400, detail="נא להזין כתובת אימייל תקינה")
    return email


def validate_password_strength(raw_password: Optional[str]) -> str:
    pw = raw_password or ""
    if len(pw) < 8:
        raise HTTPException(status_code=400, detail="הסיסמה חייבת להכיל לפחות 8 תווים")
    if len(pw) > 128:
        raise HTTPException(status_code=400, detail="הסיסמה ארוכה מדי (עד 128 תווים)")
    return pw


def sanitize_person_name(
    raw_value: Optional[str],
    field_label: str,
    required: bool = True,
    min_len: int = 2,
    max_len: int = 40,
) -> Optional[str]:
    cleaned = CONTROL_AND_TAG_RE.sub("", (raw_value or "")).strip()
    cleaned = re.sub(r"\s+", " ", cleaned)
    if not cleaned:
        if required:
            raise HTTPException(status_code=400, detail=f"נא למלא {field_label}")
        return None
    if len(cleaned) < min_len:
        raise HTTPException(status_code=400, detail=f"{field_label} חייב להכיל לפחות {min_len} תווים")
    if len(cleaned) > max_len:
        raise HTTPException(status_code=400, detail=f"{field_label} ארוך מדי (עד {max_len} תווים)")
    return cleaned


def serialize_user_profile(user: User) -> dict:
    return {
        "user_id": user.id,
        "email": user.email,
        "username": user.username,
        "first_name": user.first_name or "",
        "last_name": user.last_name or "",
        "display_name": user.display_name or "",
        "public_name": user.public_name,
        "greeting_name": user.greeting_name,
        "avatar_url": user.avatar_url,
        "is_admin": bool(user.is_admin),
        "is_active": bool(user.is_active),
        "auth_provider": user.auth_provider,
        "has_password": bool(user.hashed_password),
        "has_google": bool(user.google_id),
        "needs_account_setup": user.needs_account_setup,
    }


def serialize_auth_response(user: User) -> dict:
    access_token = auth.create_access_token(
        data={
            "uid": user.id,
            "sub": user.email or user.username or str(user.id),
        }
    )
    payload = serialize_user_profile(user)
    payload["access_token"] = access_token
    payload["token_type"] = "bearer"
    return payload


def normalize_visibility(visibility: Optional[str], default: str = "private") -> str:
    value = (visibility or default).strip().lower()
    if value not in VALID_VISIBILITIES:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid visibility '{visibility}'. Expected one of: {', '.join(VALID_VISIBILITIES)}",
        )
    return value


def ensure_share_token(recipe: Recipe, db: Session) -> str:
    if recipe.share_token:
        return recipe.share_token
    while True:
        candidate = secrets.token_urlsafe(12)
        exists = db.query(Recipe.id).filter(Recipe.share_token == candidate).first()
        if not exists:
            recipe.share_token = candidate
            return candidate


def can_view_recipe(recipe: Recipe, current_user: Optional[User], share: Optional[str] = None) -> bool:
    if recipe.visibility == "public":
        return True
    if current_user and (recipe.owner_id == current_user.id or current_user.is_admin):
        return True
    if recipe.visibility == "unlisted":
        if share and recipe.share_token and secrets.compare_digest(share, recipe.share_token):
            return True
        if current_user and any(saved.id == recipe.id for saved in current_user.saved_recipes):
            return True
    return False


def serialize_recipe_summary(recipe: Recipe) -> dict:
    return {
        "id": recipe.id,
        "title": recipe.title,
        "category": recipe.category,
        "owner_id": recipe.owner_id,
        "owner_username": recipe.owner.public_name if recipe.owner else None,
        "visibility": recipe.visibility or "public",
        "parent_recipe_id": recipe.parent_recipe_id,
        "variations_count": len(recipe.variations) if recipe.variations is not None else 0,
        "views": recipe.views or 0,
    }


HEBREW_STOP_WORDS = {"של", "עם", "מתכון", "הכי", "טעים", "טעימה", "ביתי", "ביתית", "קל", "קלה"}


def normalize_title_tokens(title: str) -> tuple[str, set[str]]:
    cleaned = re.sub(r"[^\w\s\u0590-\u05FF]", " ", (title or "").lower())
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    tokens = {
        tok.lstrip("להובמכ") if len(tok) > 3 and tok[0] in "להובמכ" else tok
        for tok in cleaned.split()
        if len(tok) >= 2 and tok not in HEBREW_STOP_WORDS
    }
    return cleaned, {t for t in tokens if len(t) >= 2 and t not in HEBREW_STOP_WORDS}


# --- Request / Response Schemas ---
class UserRegisterRequest(BaseModel):
    email: str
    password: str
    first_name: str
    last_name: str
    display_name: Optional[str] = None


class UserLoginRequest(BaseModel):
    identifier: Optional[str] = None
    email: Optional[str] = None
    username: Optional[str] = None
    password: str


class GoogleAuthRequest(BaseModel):
    credential: Optional[str] = None
    access_token: Optional[str] = None


class UserProfileUpdate(BaseModel):
    first_name: str
    last_name: str
    display_name: Optional[str] = None
    email: Optional[str] = None
    current_password: Optional[str] = None
    new_password: Optional[str] = None


class AdminUserStatusUpdate(BaseModel):
    is_active: bool


class AccountDeleteRequest(BaseModel):
    password: Optional[str] = None
    confirm_delete: bool = False


class ForgotPasswordRequest(BaseModel):
    email: str


class ResetPasswordRequest(BaseModel):
    token: str
    new_password: str


class RecipeReportRequest(BaseModel):
    reason: str


class AdminReportResolveRequest(BaseModel):
    action: str  # "dismiss" | "unpublish"


class FeatureFlagUpdateRequest(BaseModel):
    enabled: bool


def is_feature_enabled(db: Session, key: str, default: bool = True) -> bool:
    flag = db.query(FeatureFlag).filter(FeatureFlag.key == key).first()
    if not flag:
        return default
    return bool(flag.enabled)


def record_app_event(db: Session, event_type: str):
    try:
        db.add(AppEvent(event_type=event_type, created_at=datetime.utcnow()))
        db.commit()
    except Exception:
        db.rollback()


class IngredientCreate(BaseModel):
    item: str
    weight_or_quantity: str


class RecipeCreate(BaseModel):
    title: str
    category: str
    ingredients: List[IngredientCreate]
    instructions: List[str]
    image_url: Optional[str] = None
    visibility: Optional[str] = None
    request_public: Optional[bool] = None


class VisibilityUpdate(BaseModel):
    visibility: str


class AdminRecipeReviewRequest(BaseModel):
    action: str
    note: Optional[str] = None
    category: Optional[str] = None


class RecipeListResponse(BaseModel):
    id: int
    title: str
    category: str
    owner_id: int
    owner_username: Optional[str] = None
    visibility: Optional[str] = "public"
    parent_recipe_id: Optional[int] = None
    variations_count: Optional[int] = 0
    views: Optional[int] = 0
    image_url: Optional[str] = None

    class Config:
        from_attributes = True


MAX_IMAGE_URL_CHARS = int(os.getenv("MAX_IMAGE_URL_CHARS", str(4_200_000)))
ALLOWED_DATA_IMAGE_PREFIXES = (
    "data:image/jpeg;",
    "data:image/jpg;",
    "data:image/png;",
    "data:image/webp;",
    "data:image/gif;",
    "data:image/heic;",
    "data:image/heif;",
)


DATA_IMAGE_URI_RE = re.compile(
    r"^data:image/(jpeg|jpg|png|webp|gif|heic|heif);base64,(.+)$",
    re.IGNORECASE | re.DOTALL,
)
IMAGE_EXT_MAP = {
    "jpeg": ".jpg",
    "jpg": ".jpg",
    "png": ".png",
    "webp": ".webp",
    "gif": ".gif",
    "heic": ".heic",
    "heif": ".heif",
}


def validate_image_url(raw_image_url: Optional[str]) -> Optional[str]:
    if raw_image_url is None:
        return None
    cleaned = raw_image_url.strip()
    if not cleaned:
        return None
    if len(cleaned) > MAX_IMAGE_URL_CHARS:
        raise HTTPException(
            status_code=413,
            detail="תמונת המנה גדולה מדי (עד 3MB). אנא בחר תמונה קטנה יותר.",
        )
    lower = cleaned.lower()
    if lower.startswith(ALLOWED_DATA_IMAGE_PREFIXES):
        return cleaned
    if lower.startswith(("https://", "http://", "/assets/", "../assets/", "/uploads/")):
        return cleaned
    raise HTTPException(status_code=400, detail="פורמט תמונת המנה אינו נתמך")


def persist_dish_image_if_data_uri(validated_image_url: Optional[str]) -> Optional[str]:
    """Saves base64 dish photos into backend/uploads/dishes/ and returns a lightweight /uploads/... path."""
    if not validated_image_url:
        return None
    match = DATA_IMAGE_URI_RE.match(validated_image_url)
    if not match:
        return validated_image_url

    subtype = match.group(1).lower()
    b64_payload = match.group(2)
    try:
        img_bytes = base64.b64decode(b64_payload, validate=True)
    except Exception:
        raise HTTPException(status_code=400, detail="קובץ התמונה פגום ולא ניתן לשמור אותו")

    if len(img_bytes) == 0:
        raise HTTPException(status_code=400, detail="קובץ התמונה ריק")

    os.makedirs(DISH_UPLOADS_DIR, exist_ok=True)
    filename = f"{uuid.uuid4().hex}{IMAGE_EXT_MAP.get(subtype, '.jpg')}"
    file_path = os.path.join(DISH_UPLOADS_DIR, filename)
    with open(file_path, "wb") as out_f:
        out_f.write(img_bytes)

    return f"/uploads/dishes/{filename}"


def cleanup_unreferenced_dish_file(image_url: Optional[str], db: Session, exclude_recipe_id: Optional[int] = None):
    if not image_url or not image_url.startswith("/uploads/dishes/"):
        return
    q = db.query(Recipe.id).filter(Recipe.image_url == image_url)
    if exclude_recipe_id is not None:
        q = q.filter(Recipe.id != exclude_recipe_id)
    if q.first() is not None:
        return
    safe_name = os.path.basename(image_url)
    target_path = os.path.join(DISH_UPLOADS_DIR, safe_name)
    if os.path.isfile(target_path):
        try:
            os.remove(target_path)
        except OSError:
            pass


def validate_and_clean_recipe_payload(recipe: RecipeCreate) -> tuple[str, str, list[tuple[str, str]], list[str]]:
    title = CONTROL_AND_TAG_RE.sub("", (recipe.title or "")).strip()
    title = re.sub(r"\s+", " ", title)
    if len(title) < 2 or len(title) > 120:
        raise HTTPException(status_code=400, detail="שם המתכון חייב להכיל בין 2 ל-120 תווים")

    category = CONTROL_AND_TAG_RE.sub("", (recipe.category or "")).strip()
    if not category or len(category) > 60:
        raise HTTPException(status_code=400, detail="נא לבחור קטגוריה תקינה למתכון")

    cleaned_ingredients: list[tuple[str, str]] = []
    for ing in recipe.ingredients or []:
        item = CONTROL_AND_TAG_RE.sub("", (ing.item or "")).strip()
        qty = CONTROL_AND_TAG_RE.sub("", (ing.weight_or_quantity or "")).strip()
        if not item and not qty:
            continue
        if not item:
            raise HTTPException(status_code=400, detail="לכל מצרך חייב להיות שם מצרך")
        if len(item) > 120 or len(qty) > 80:
            raise HTTPException(status_code=400, detail="טקסט המצרך ארוך מדי")
        cleaned_ingredients.append((item, qty))

    if not cleaned_ingredients:
        raise HTTPException(status_code=400, detail="יש להוסיף לפחות מצרך אחד למתכון")

    cleaned_instructions: list[str] = []
    for step in recipe.instructions or []:
        step_clean = CONTROL_AND_TAG_RE.sub("", (step or "")).strip()
        if not step_clean:
            continue
        if len(step_clean) > 2000:
            raise HTTPException(status_code=400, detail="שלב הכנה ארוך מדי (עד 2000 תווים)")
        cleaned_instructions.append(step_clean)

    if not cleaned_instructions:
        raise HTTPException(status_code=400, detail="יש להוסיף לפחות שלב הכנה אחד למתכון")

    return title, category, cleaned_ingredients, cleaned_instructions


@app.api_route("/api/health", methods=["GET", "HEAD"])
def health_check(db: Session = Depends(get_db)):
    try:
        db.execute(text("SELECT 1"))
    except Exception:
        logger.exception("Health check database ping failed")
        raise HTTPException(status_code=503, detail="Database unavailable")
    return {
        "status": "ok",
        "database": "ok",
        "timestamp": datetime.utcnow().isoformat() + "Z",
    }


@app.get("/api/config/flags")
def get_public_feature_flags(db: Session = Depends(get_db)):
    flags = db.query(FeatureFlag).all()
    return {f.key: bool(f.enabled) for f in flags}


# --- AUTHENTICATION & USER PROFILE ENDPOINTS ---
@app.get("/api/auth/config")
def get_auth_config():
    client_id = auth.get_google_client_id()
    return {"google_client_id": client_id or None}


@app.post("/api/register")
def register_user(
    payload: UserRegisterRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    check_auth_rate_limit(request)
    if not is_feature_enabled(db, "registration_enabled", default=True):
        raise HTTPException(status_code=503, detail="הרשמת משתמשים חדשים מושהית זמנית. נסה שוב מאוחר יותר.")

    email = validate_email_address(payload.email)
    password = validate_password_strength(payload.password)
    first_name = sanitize_person_name(payload.first_name, "שם פרטי", required=True, min_len=2, max_len=40)
    last_name = sanitize_person_name(payload.last_name, "שם משפחה", required=True, min_len=2, max_len=40)
    display_name = sanitize_person_name(payload.display_name, "שם המטבח", required=False, min_len=2, max_len=50)

    existing_email = db.query(User).filter(func.lower(User.email) == email).first()
    if existing_email:
        raise HTTPException(status_code=400, detail="כתובת האימייל הזו כבר רשומה במערכת")

    hashed_password = auth.get_password_hash(password)
    user_is_admin = auth.is_configured_admin_email(email)

    new_user = User(
        email=email,
        username=None,
        hashed_password=hashed_password,
        first_name=first_name,
        last_name=last_name,
        display_name=display_name,
        is_admin=user_is_admin,
        is_active=True,
    )
    db.add(new_user)
    db.commit()
    db.refresh(new_user)

    response = serialize_auth_response(new_user)
    response["message"] = "החשבון נוצר בהצלחה"
    return response


@app.post("/api/login")
def login(
    payload: UserLoginRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    check_auth_rate_limit(request)

    login_key = (payload.identifier or payload.email or payload.username or "").strip()
    if not login_key or not payload.password:
        raise HTTPException(status_code=400, detail="נא להזין אימייל (או שם משתמש) וסיסמה")

    # 1. Primary lookup by email (case-insensitive)
    db_user = db.query(User).filter(func.lower(User.email) == login_key.lower()).first()
    # 2. Fallback lookup by legacy username (so existing accounts like 'matan' & 'איילת אשכנזי' keep working)
    if not db_user:
        db_user = db.query(User).filter(func.lower(User.username) == login_key.lower()).first()

    if not db_user:
        raise HTTPException(status_code=401, detail="אימייל או סיסמה שגויים")

    if not db_user.is_active:
        raise HTTPException(status_code=403, detail="חשבון זה הושהה. פנה למנהל המערכת")

    if not db_user.hashed_password:
        raise HTTPException(
            status_code=401,
            detail="חשבון זה רשום באמצעות Google. לחץ על 'המשך עם Google' להתחברות",
        )

    if not auth.verify_password(payload.password, db_user.hashed_password):
        raise HTTPException(status_code=401, detail="אימייל או סיסמה שגויים")

    if db_user.email and auth.is_configured_admin_email(db_user.email) and not db_user.is_admin:
        db_user.is_admin = True
        db.commit()

    return serialize_auth_response(db_user)


@app.post("/api/auth/google")
def google_login_or_register(
    payload: GoogleAuthRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    check_auth_rate_limit(request)

    if not payload.credential and not payload.access_token:
        raise HTTPException(status_code=400, detail="חסר אסימון הזדהות של Google")

    try:
        if payload.access_token:
            claims = auth.verify_google_access_token(payload.access_token)
        else:
            claims = auth.verify_google_token(payload.credential)
    except RuntimeError:
        raise HTTPException(status_code=503, detail="התחברות עם Google עדיין לא הוגדרה בשרת")
    except Exception:
        raise HTTPException(status_code=401, detail="אימות חשבון Google נכשל")

    google_id = claims["google_id"]
    email = claims["email"]

    # Match by google_id first, or link automatically to an existing account with the same verified email
    db_user = db.query(User).filter(User.google_id == google_id).first()
    if not db_user:
        db_user = db.query(User).filter(func.lower(User.email) == email).first()

    if db_user:
        if not db_user.is_active:
            raise HTTPException(status_code=403, detail="חשבון זה הושהה. פנה למנהל המערכת")
        changed = False
        if not db_user.google_id:
            db_user.google_id = google_id
            changed = True
        if not db_user.email:
            db_user.email = email
            changed = True
        if claims.get("avatar_url") and not db_user.avatar_url:
            db_user.avatar_url = claims["avatar_url"]
            changed = True
        if not db_user.first_name and claims.get("first_name"):
            db_user.first_name = claims["first_name"]
            changed = True
        if not db_user.last_name and claims.get("last_name"):
            db_user.last_name = claims["last_name"]
            changed = True
        if auth.is_configured_admin_email(email) and not db_user.is_admin:
            db_user.is_admin = True
            changed = True
        if changed:
            db.commit()
            db.refresh(db_user)
    else:
        db_user = User(
            email=email,
            username=None,
            hashed_password=None,
            first_name=(claims.get("first_name") or email.split("@", 1)[0])[:40],
            last_name=(claims.get("last_name") or "")[:40],
            google_id=google_id,
            avatar_url=claims.get("avatar_url"),
            is_admin=auth.is_configured_admin_email(email),
            is_active=True,
        )
        db.add(db_user)
        db.commit()
        db.refresh(db_user)

    return serialize_auth_response(db_user)


@app.post("/api/auth/forgot-password")
def forgot_password(
    payload: ForgotPasswordRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    check_auth_rate_limit(request)
    email = validate_email_address(payload.email)
    user = db.query(User).filter(func.lower(User.email) == email, User.is_active == True).first()  # noqa: E712

    if user:
        raw_token = secrets.token_urlsafe(32)
        token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
        expires_at = datetime.utcnow() + timedelta(minutes=30)

        # Invalidate any older unused reset tokens for this user
        db.query(PasswordResetToken).filter(
            PasswordResetToken.user_id == user.id,
            PasswordResetToken.used == False,  # noqa: E712
        ).update({"used": True}, synchronize_session=False)

        db.add(
            PasswordResetToken(
                user_id=user.id,
                token_hash=token_hash,
                expires_at=expires_at,
                used=False,
            )
        )
        db.commit()

        base_url = str(request.base_url).rstrip("/")
        reset_url = f"{base_url}/views/login.html?reset_token={raw_token}"
        try:
            send_password_reset_email(email, reset_url, recipient_name=user.greeting_name)
        except Exception:
            logger.exception("Failed sending password reset email for user_id=%s", user.id)

    # Always return a generic response so we never reveal whether an email is registered
    return {"message": "אם כתובת האימייל רשומה במערכת, נשלח אליך קישור לאיפוס סיסמה."}


@app.post("/api/auth/reset-password")
def reset_password(
    payload: ResetPasswordRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    check_auth_rate_limit(request)
    raw_token = (payload.token or "").strip()
    if len(raw_token) < 16:
        raise HTTPException(status_code=400, detail="קישור איפוס הסיסמה אינו תקין או שפג תוקפו")

    new_pw = validate_password_strength(payload.new_password)
    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()

    token_row = (
        db.query(PasswordResetToken)
        .filter(
            PasswordResetToken.token_hash == token_hash,
            PasswordResetToken.used == False,  # noqa: E712
        )
        .first()
    )
    if not token_row or token_row.expires_at < datetime.utcnow():
        raise HTTPException(status_code=400, detail="קישור איפוס הסיסמה פג תוקף או כבר נוצל. בקש קישור חדש.")

    user = db.query(User).filter(User.id == token_row.user_id, User.is_active == True).first()  # noqa: E712
    if not user:
        raise HTTPException(status_code=400, detail="לא ניתן לאפס סיסמה עבור חשבון זה")

    user.hashed_password = auth.get_password_hash(new_pw)
    token_row.used = True
    db.commit()
    return {"message": "הסיסמה עודכנה בהצלחה! כעת ניתן להתחבר עם הסיסמה החדשה."}


@app.get("/api/users/me")
def get_my_profile(current_user: User = Depends(get_current_user)):
    return serialize_user_profile(current_user)


@app.put("/api/users/me")
def update_my_profile(
    payload: UserProfileUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    first_name = sanitize_person_name(payload.first_name, "שם פרטי", required=True, min_len=2, max_len=40)
    last_name = sanitize_person_name(payload.last_name, "שם משפחה", required=True, min_len=2, max_len=40)
    display_name = sanitize_person_name(payload.display_name, "שם המטבח", required=False, min_len=2, max_len=50)

    if payload.email is not None and payload.email.strip() != "":
        email = validate_email_address(payload.email)
        conflict = (
            db.query(User)
            .filter(func.lower(User.email) == email, User.id != current_user.id)
            .first()
        )
        if conflict:
            raise HTTPException(status_code=400, detail="כתובת האימייל הזו כבר משויכת לחשבון אחר")
        current_user.email = email
        if auth.is_configured_admin_email(email):
            current_user.is_admin = True
    elif not current_user.email:
        raise HTTPException(status_code=400, detail="נא להוסיף כתובת אימייל לעדכון החשבון")

    if payload.new_password:
        new_pw = validate_password_strength(payload.new_password)
        if current_user.hashed_password:
            if not payload.current_password or not auth.verify_password(
                payload.current_password, current_user.hashed_password
            ):
                raise HTTPException(status_code=400, detail="הסיסמה הנוכחית שגויה")
        current_user.hashed_password = auth.get_password_hash(new_pw)

    current_user.first_name = first_name
    current_user.last_name = last_name
    current_user.display_name = display_name

    db.commit()
    db.refresh(current_user)
    response = serialize_user_profile(current_user)
    response["message"] = "הפרופיל עודכן בהצלחה"
    return response


@app.post("/api/users/me/link-google")
def link_google_to_existing_account(
    payload: GoogleAuthRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not payload.credential and not payload.access_token:
        raise HTTPException(status_code=400, detail="חסר אסימון הזדהות של Google")

    try:
        if payload.access_token:
            claims = auth.verify_google_access_token(payload.access_token)
        else:
            claims = auth.verify_google_token(payload.credential)
    except RuntimeError:
        raise HTTPException(status_code=503, detail="התחברות עם Google עדיין לא הוגדרה בשרת")
    except Exception:
        raise HTTPException(status_code=401, detail="אימות חשבון Google נכשל")

    conflict_gid = (
        db.query(User)
        .filter(User.google_id == claims["google_id"], User.id != current_user.id)
        .first()
    )
    conflict_email = (
        db.query(User)
        .filter(func.lower(User.email) == claims["email"], User.id != current_user.id)
        .first()
    )
    if conflict_gid or conflict_email:
        raise HTTPException(status_code=400, detail="חשבון Google זה כבר מחובר למשתמש אחר")

    current_user.google_id = claims["google_id"]
    current_user.email = claims["email"]
    if claims.get("avatar_url"):
        current_user.avatar_url = claims["avatar_url"]
    if not current_user.first_name and claims.get("first_name"):
        current_user.first_name = claims["first_name"]
    if not current_user.last_name and claims.get("last_name"):
        current_user.last_name = claims["last_name"]
    if auth.is_configured_admin_email(claims["email"]):
        current_user.is_admin = True

    db.commit()
    db.refresh(current_user)
    response = serialize_user_profile(current_user)
    response["message"] = "חשבון Google חובר בהצלחה"
    return response


@app.delete("/api/users/me")
def delete_my_account(
    payload: AccountDeleteRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not payload.confirm_delete:
        raise HTTPException(status_code=400, detail="יש לאשר את מחיקת החשבון לצמיתות")
    if current_user.is_admin:
        raise HTTPException(status_code=403, detail="לא ניתן למחוק חשבון מנהל מערכת דרך עמוד הפרופיל")

    if current_user.hashed_password:
        if not payload.password or not auth.verify_password(payload.password, current_user.hashed_password):
            raise HTTPException(status_code=400, detail="הסיסמה שהוזנה שגויה")

    user_recipes = db.query(Recipe).filter(Recipe.owner_id == current_user.id).all()
    for r in user_recipes:
        db.query(Recipe).filter(Recipe.parent_recipe_id == r.id).update(
            {"parent_recipe_id": None}, synchronize_session=False
        )
        db.delete(r)

    current_user.saved_recipes.clear()
    db.delete(current_user)
    db.commit()
    return {"message": "החשבון וכל הנתונים המשויכים אליו נמחקו לצמיתות"}


@app.get("/api/users/me/export")
def export_my_cookbook(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    owned_recipes = (
        db.query(Recipe)
        .filter(Recipe.owner_id == current_user.id)
        .order_by(desc(Recipe.created_at))
        .all()
    )
    exported_owned = []
    for r in owned_recipes:
        ordered_inst = sorted(r.instructions, key=lambda inst: inst.step_number or 0)
        exported_owned.append(
            {
                "id": r.id,
                "title": r.title,
                "category": r.category,
                "visibility": r.visibility,
                "created_at": r.created_at.isoformat() if r.created_at else None,
                "ingredients": [{"item": i.item, "amount": i.amount} for i in r.ingredients],
                "instructions": [inst.instruction_text for inst in ordered_inst],
            }
        )

    exported_saved = [
        {
            "id": r.id,
            "title": r.title,
            "category": r.category,
            "owner_username": r.owner.public_name if r.owner else None,
        }
        for r in current_user.saved_recipes
        if r.owner_id != current_user.id and r.visibility in ("public", "unlisted")
    ]

    return {
        "exported_at": datetime.utcnow().isoformat() + "Z",
        "user": {
            "public_name": current_user.public_name,
            "first_name": current_user.first_name or "",
            "last_name": current_user.last_name or "",
            "display_name": current_user.display_name or "",
            "email": current_user.email,
        },
        "owned_recipes": exported_owned,
        "saved_recipes": exported_saved,
    }


# --- OCR & RECIPE ENDPOINTS ---
@app.post("/api/upload-scan")
def upload_and_scan(
    request: Request,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not is_feature_enabled(db, "ai_scanning_enabled", default=True):
        raise HTTPException(
            status_code=503,
            detail="שירות הסריקה ב-AI מושהה זמנית. ניתן להמשיך להזין מתכונים ידנית.",
        )
    check_scan_rate_limit(request, current_user.id)

    # Global daily AI scan safety cap to protect against unexpected API cost spikes
    since_24h = datetime.utcnow() - timedelta(hours=24)
    global_daily_scans = (
        db.query(AppEvent)
        .filter(AppEvent.event_type == "scan_started", AppEvent.created_at >= since_24h)
        .count()
    )
    if global_daily_scans >= MAX_GLOBAL_SCANS_PER_DAY:
        raise HTTPException(
            status_code=503,
            detail="שירות הסריקה ב-AI הגיע למכסה היומית של המערכת. ניתן להזין מתכונים ידנית ולנסות שוב מחר.",
        )

    acquired = SCAN_SEMAPHORE.acquire(timeout=2.0)
    if not acquired:
        raise HTTPException(
            status_code=503,
            detail="יש כרגע עומס רגעי בסורק ה-AI. אנא נסה שוב בעוד מספר שניות.",
        )

    try:
        record_app_event(db, "scan_started")
        image_bytes = file.file.read()
        if len(image_bytes) > 10 * 1024 * 1024:
            raise HTTPException(status_code=413, detail="הקובץ גדול מדי לסריקה")
        scanned_data = process_recipe_image(image_bytes)
        record_app_event(db, "scan_succeeded")
        return scanned_data
    except HTTPException:
        raise
    except Exception as e:
        error_msg = str(e)
        logger.error("CRITICAL SCAN ERROR: %s", error_msg)

        if "429" in error_msg or "quota" in error_msg.lower():
            raise HTTPException(
                status_code=429,
                detail="עומס רגעי בשירות הסריקה או הגעה למכסת הבטיחות. נסה שוב בעוד מספר שניות.",
            )

        raise HTTPException(status_code=500, detail="שגיאה פנימית בסריקה")
    finally:
        SCAN_SEMAPHORE.release()


@app.post("/api/recipes")
def create_recipe(
    recipe: RecipeCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    title, category, cleaned_ingredients, cleaned_instructions = validate_and_clean_recipe_payload(recipe)
    validated_image_url = persist_dish_image_if_data_uri(validate_image_url(recipe.image_url))

    requested_vis = (recipe.visibility or "private").strip().lower()
    if requested_vis == "public":
        raise HTTPException(
            status_code=403,
            detail="כל מתכון מועלה תחילה כמתכון אישי. לפרסום במאגר הציבורי יש להגיש בקשה לאישור מנהל.",
        )

    vis = normalize_visibility(requested_vis, default="private")
    wants_public = bool(recipe.request_public)
    if wants_public and not is_feature_enabled(db, "public_requests_enabled", default=True):
        wants_public = False

    db_recipe = Recipe(
        title=title,
        category=category,
        image_url=validated_image_url,
        owner_id=current_user.id,
        visibility=vis,
        public_request_status="pending" if wants_public else "none",
        public_requested_at=datetime.utcnow() if wants_public else None,
        public_review_note=None,
    )
    if vis == "unlisted":
        ensure_share_token(db_recipe, db)

    db.add(db_recipe)
    db.commit()
    db.refresh(db_recipe)

    for item, qty in cleaned_ingredients:
        db.add(Ingredient(item=item, amount=qty, recipe_id=db_recipe.id))

    for i, step_text in enumerate(cleaned_instructions):
        db.add(Instruction(step_number=i + 1, instruction_text=step_text, recipe_id=db_recipe.id))

    db.commit()
    record_app_event(db, "recipe_created")
    if wants_public:
        record_app_event(db, "public_requested")
    return {
        "message": "Recipe saved successfully!",
        "recipe_id": db_recipe.id,
        "visibility": db_recipe.visibility,
        "public_request_status": db_recipe.public_request_status,
        "share_token": db_recipe.share_token,
    }


@app.get("/api/recipes", response_model=List[RecipeListResponse])
def get_recipes(
    category: Optional[str] = Query(default=None),
    q: Optional[str] = Query(default=None),
    limit: Optional[int] = Query(default=None, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
):
    query = (
        db.query(Recipe)
        .options(defer(Recipe.image_url))
        .filter(Recipe.visibility == "public")
    )
    if category and category.strip():
        query = query.filter(Recipe.category == category.strip())
    if q and q.strip():
        query = query.filter(Recipe.title.ilike(f"%{q.strip()}%"))

    query = query.order_by(desc(Recipe.created_at))
    if offset > 0:
        query = query.offset(offset)
    if limit is not None:
        query = query.limit(limit)

    recipes = query.all()
    return [serialize_recipe_summary(r) for r in recipes]


@app.get("/api/recipes/top10", response_model=List[RecipeListResponse])
def get_top_10_recipes(db: Session = Depends(get_db)):
    recipes = (
        db.query(Recipe)
        .options(defer(Recipe.image_url))
        .filter(Recipe.visibility == "public")
        .order_by(desc(Recipe.views))
        .limit(10)
        .all()
    )
    return [serialize_recipe_summary(r) for r in recipes]


@app.get("/api/recipes/recent", response_model=List[RecipeListResponse])
def get_recent_recipes(limit: int = 10, db: Session = Depends(get_db)):
    recipes = (
        db.query(Recipe)
        .options(defer(Recipe.image_url))
        .filter(Recipe.visibility == "public")
        .order_by(desc(Recipe.created_at))
        .limit(limit)
        .all()
    )
    return [serialize_recipe_summary(r) for r in recipes]


@app.get("/api/recipes/check-similar")
def check_similar_public_recipes(
    title: str = Query(..., min_length=1),
    exclude_id: Optional[int] = None,
    db: Session = Depends(get_db),
):
    norm_query, query_tokens = normalize_title_tokens(title)
    if len(norm_query) < 2:
        return {"similar": []}

    public_q = db.query(Recipe).options(defer(Recipe.image_url)).filter(Recipe.visibility == "public")
    if exclude_id is not None:
        public_q = public_q.filter(Recipe.id != exclude_id)

    candidates = public_q.all()
    scored = []
    for cand in candidates:
        norm_cand, cand_tokens = normalize_title_tokens(cand.title)
        if not norm_cand:
            continue

        score = 0.0
        if norm_query == norm_cand:
            score = 1.0
        elif norm_query in norm_cand or norm_cand in norm_query:
            score = 0.85
        elif query_tokens and cand_tokens:
            overlap = len(query_tokens & cand_tokens)
            union = len(query_tokens | cand_tokens)
            jaccard = overlap / union if union else 0.0
            coverage = overlap / len(query_tokens)
            if overlap >= 2 or (overlap == 1 and len(query_tokens) == 1 and len(cand_tokens) <= 2):
                score = max(jaccard, coverage * 0.75)

        if score >= 0.45:
            scored.append((score, cand.views or 0, cand))

    scored.sort(key=lambda item: (item[0], item[1]), reverse=True)
    return {
        "similar": [
            {
                "id": r.id,
                "title": r.title,
                "category": r.category,
                "owner_username": r.owner.public_name if r.owner else None,
                "views": r.views or 0,
            }
            for _, _, r in scored[:5]
        ]
    }


@app.get("/api/recipes/{recipe_id}")
def get_recipe(
    recipe_id: int,
    share: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: Optional[User] = Depends(get_optional_current_user),
):
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    if not can_view_recipe(recipe, current_user, share):
        raise HTTPException(status_code=403, detail="מתכון זה הוא אישי ואינו פתוח לצפייה")

    is_owner_or_admin = bool(
        current_user and (recipe.owner_id == current_user.id or current_user.is_admin)
    )
    expose_share_token = recipe.share_token if (is_owner_or_admin or recipe.visibility == "unlisted") else None

    parent_info = None
    if recipe.parent_recipe_id:
        parent = db.query(Recipe).filter(Recipe.id == recipe.parent_recipe_id).first()
        if parent:
            parent_info = {
                "id": parent.id,
                "title": parent.title,
                "owner_username": parent.owner.public_name if parent.owner else None,
                "can_view": can_view_recipe(parent, current_user),
            }

    ordered_instructions = sorted(recipe.instructions, key=lambda inst: inst.step_number or 0)
    raw_req_status = recipe.public_request_status or ("approved" if recipe.visibility == "public" else "none")

    return {
        "id": recipe.id,
        "title": recipe.title,
        "category": recipe.category,
        "owner_id": recipe.owner_id,
        "owner_username": recipe.owner.public_name if recipe.owner else None,
        "visibility": recipe.visibility or "public",
        "public_request_status": raw_req_status if is_owner_or_admin else ("approved" if recipe.visibility == "public" else "none"),
        "public_requested_at": recipe.public_requested_at if is_owner_or_admin else None,
        "public_review_note": recipe.public_review_note if is_owner_or_admin else None,
        "share_token": expose_share_token,
        "parent_recipe_id": recipe.parent_recipe_id,
        "parent_recipe": parent_info,
        "variations_count": len(recipe.variations) if recipe.variations is not None else 0,
        "views": recipe.views or 0,
        "image_url": recipe.image_url,
        "ingredients": [{"item": i.item, "amount": i.amount} for i in recipe.ingredients],
        "instructions": [inst.instruction_text for inst in ordered_instructions],
    }


@app.put("/api/recipes/{recipe_id}")
def edit_recipe(
    recipe_id: int,
    recipe_update: RecipeCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    if recipe.owner_id != current_user.id and not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Not authorized to edit this recipe")

    if (
        recipe_update.visibility is not None
        and recipe_update.visibility.strip().lower() == "public"
        and not current_user.is_admin
    ):
        raise HTTPException(
            status_code=403,
            detail="פרסום למאגר הציבורי דורש הגשת בקשה ואישור מנהל",
        )

    title, category, cleaned_ingredients, cleaned_instructions = validate_and_clean_recipe_payload(recipe_update)
    recipe.title = title
    recipe.category = category

    reapproval_required = False
    was_public = recipe.visibility == "public"

    if was_public and not current_user.is_admin:
        # Non-admin editing an already-approved public recipe either makes it private or sends edits for re-approval
        if recipe_update.visibility == "private" and recipe_update.request_public is False:
            recipe.visibility = "private"
            recipe.public_request_status = "none"
            recipe.public_requested_at = None
            recipe.public_review_note = None
        else:
            recipe.visibility = "private"
            recipe.public_request_status = "pending"
            recipe.public_requested_at = datetime.utcnow()
            recipe.public_review_note = None
            reapproval_required = True
    else:
        if recipe_update.visibility is not None:
            recipe.visibility = normalize_visibility(recipe_update.visibility)
            if recipe.visibility == "unlisted":
                ensure_share_token(recipe, db)
            elif recipe.visibility == "public" and current_user.is_admin:
                recipe.public_request_status = "approved"
                recipe.public_review_note = None
            elif recipe.visibility == "private" and was_public:
                recipe.public_request_status = "none"
                recipe.public_requested_at = None
                recipe.public_review_note = None

        if recipe.visibility != "public":
            if recipe_update.request_public is True:
                if recipe.public_request_status != "pending":
                    recipe.public_requested_at = datetime.utcnow()
                recipe.public_request_status = "pending"
                recipe.public_review_note = None
            elif recipe_update.request_public is False and recipe.public_request_status == "pending":
                recipe.public_request_status = "none"
                recipe.public_requested_at = None

    if recipe_update.image_url is not None:
        old_image = recipe.image_url
        recipe.image_url = persist_dish_image_if_data_uri(validate_image_url(recipe_update.image_url))
        if old_image and old_image != recipe.image_url:
            cleanup_unreferenced_dish_file(old_image, db, exclude_recipe_id=recipe_id)

    db.query(Ingredient).filter(Ingredient.recipe_id == recipe_id).delete()
    db.query(Instruction).filter(Instruction.recipe_id == recipe_id).delete()

    for item, qty in cleaned_ingredients:
        db.add(Ingredient(item=item, amount=qty, recipe_id=recipe_id))

    for i, step_text in enumerate(cleaned_instructions):
        db.add(Instruction(step_number=i + 1, instruction_text=step_text, recipe_id=recipe_id))

    db.commit()
    return {
        "message": "Recipe updated successfully",
        "visibility": recipe.visibility,
        "public_request_status": recipe.public_request_status,
        "share_token": recipe.share_token,
        "reapproval_required": reapproval_required,
    }


@app.patch("/api/recipes/{recipe_id}/visibility")
def update_recipe_visibility(
    recipe_id: int,
    payload: VisibilityUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    if recipe.owner_id != current_user.id and not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Not authorized to update this recipe")

    next_vis = normalize_visibility(payload.visibility)
    if next_vis == "public":
        raise HTTPException(
            status_code=403,
            detail="פרסום למאגר הציבורי דורש הגשת בקשה ואישור מנהל",
        )

    was_public = recipe.visibility == "public"
    recipe.visibility = next_vis
    if recipe.visibility == "unlisted":
        ensure_share_token(recipe, db)

    if was_public:
        recipe.public_request_status = "none"
        recipe.public_requested_at = None
        recipe.public_review_note = None

    db.commit()
    return {
        "message": "Visibility updated",
        "recipe_id": recipe.id,
        "visibility": recipe.visibility,
        "public_request_status": recipe.public_request_status,
        "share_token": recipe.share_token,
    }


@app.post("/api/recipes/{recipe_id}/public-request")
def request_recipe_public(
    recipe_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    if recipe.owner_id != current_user.id:
        raise HTTPException(status_code=403, detail="רק בעל המתכון יכול להגיש בקשה לפרסום")

    if recipe.visibility == "public":
        raise HTTPException(status_code=400, detail="המתכון כבר מפורסם במאגר הציבורי")

    if not is_feature_enabled(db, "public_requests_enabled", default=True):
        raise HTTPException(status_code=503, detail="הגשת בקשות לפרסום ציבורי מושהית זמנית.")

    recipe.public_request_status = "pending"
    recipe.public_requested_at = datetime.utcnow()
    recipe.public_review_note = None
    db.commit()
    record_app_event(db, "public_requested")

    return {
        "message": "הבקשה לפרסום במאגר הציבורי נשלחה לאישור מנהל",
        "recipe_id": recipe.id,
        "visibility": recipe.visibility,
        "public_request_status": recipe.public_request_status,
        "public_requested_at": recipe.public_requested_at,
    }


@app.delete("/api/recipes/{recipe_id}/public-request")
def cancel_recipe_public_request(
    recipe_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    if recipe.owner_id != current_user.id and not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Not authorized to update this recipe")

    if recipe.visibility == "public":
        raise HTTPException(status_code=400, detail="המתכון כבר ציבורי. ניתן להעבירו למצב אישי.")

    recipe.public_request_status = "none"
    recipe.public_requested_at = None
    recipe.public_review_note = None
    db.commit()

    return {
        "message": "הבקשה לפרסום ציבורי בוטלה",
        "recipe_id": recipe.id,
        "visibility": recipe.visibility,
        "public_request_status": recipe.public_request_status,
    }


@app.post("/api/recipes/{recipe_id}/report")
def report_public_recipe(
    recipe_id: int,
    payload: RecipeReportRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe or recipe.visibility != "public":
        raise HTTPException(status_code=404, detail="המתכון לא נמצא במאגר הציבורי")
    if recipe.owner_id == current_user.id:
        raise HTTPException(status_code=400, detail="לא ניתן לדווח על מתכון שלך")

    reason = CONTROL_AND_TAG_RE.sub("", (payload.reason or "")).strip()[:300]
    if len(reason) < 3:
        raise HTTPException(status_code=400, detail="נא לציין סיבה קצרה לדיווח")

    existing = (
        db.query(RecipeReport)
        .filter(
            RecipeReport.recipe_id == recipe_id,
            RecipeReport.reporter_id == current_user.id,
            RecipeReport.status == "open",
        )
        .first()
    )
    if existing:
        raise HTTPException(status_code=400, detail="כבר שלחת דיווח פתוח עבור מתכון זה")

    report = RecipeReport(
        recipe_id=recipe_id,
        reporter_id=current_user.id,
        reason=reason,
        status="open",
    )
    db.add(report)
    db.commit()
    db.refresh(report)
    return {"message": "הדיווח נשלח לבדיקת מנהל המערכת. תודה!", "report_id": report.id}


@app.post("/api/recipes/{recipe_id}/fork")
def fork_recipe(
    recipe_id: int,
    share: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    source = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not source:
        raise HTTPException(status_code=404, detail="Recipe not found")

    if not can_view_recipe(source, current_user, share):
        raise HTTPException(status_code=403, detail="Not authorized to fork this recipe")

    forked = Recipe(
        title=source.title,
        category=source.category,
        image_url=source.image_url,
        owner_id=current_user.id,
        visibility="private",
        parent_recipe_id=source.id,
    )
    db.add(forked)
    db.commit()
    db.refresh(forked)

    for ing in source.ingredients:
        db.add(Ingredient(item=ing.item, amount=ing.amount, recipe_id=forked.id))

    ordered_instructions = sorted(source.instructions, key=lambda inst: inst.step_number or 0)
    for idx, inst in enumerate(ordered_instructions):
        db.add(Instruction(step_number=idx + 1, instruction_text=inst.instruction_text, recipe_id=forked.id))

    db.commit()
    return {
        "message": "נוצרה גרסה אישית בספרייה שלך",
        "recipe_id": forked.id,
        "parent_recipe_id": source.id,
        "visibility": forked.visibility,
    }


@app.delete("/api/recipes/{recipe_id}")
def delete_recipe(
    recipe_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    if recipe.owner_id != current_user.id and not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Not authorized to delete this recipe")

    old_image = recipe.image_url
    db.query(Recipe).filter(Recipe.parent_recipe_id == recipe_id).update(
        {"parent_recipe_id": None}, synchronize_session=False
    )
    db.delete(recipe)
    db.commit()
    cleanup_unreferenced_dish_file(old_image, db)
    return {"message": "Recipe deleted successfully"}


@app.post("/api/recipes/{recipe_id}/save")
def save_recipe(
    recipe_id: int,
    share: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    if not can_view_recipe(recipe, current_user, share):
        raise HTTPException(status_code=403, detail="מתכון זה הוא אישי ואינו פתוח לשמירה")

    if recipe not in current_user.saved_recipes:
        current_user.saved_recipes.append(recipe)
        db.commit()

    return {"message": "Recipe saved to your favorites"}


@app.delete("/api/recipes/{recipe_id}/save")
def unsave_recipe(
    recipe_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    if recipe in current_user.saved_recipes:
        current_user.saved_recipes.remove(recipe)
        db.commit()

    return {"message": "Recipe removed from your favorites"}


@app.get("/api/users/me/saved-recipes")
def get_saved_recipes(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    accessible_saved = [
        recipe
        for recipe in current_user.saved_recipes
        if recipe.owner_id == current_user.id or recipe.visibility in ("public", "unlisted")
    ]
    return [
        {
            "id": recipe.id,
            "title": recipe.title,
            "category": recipe.category,
            "owner_id": recipe.owner_id,
            "visibility": recipe.visibility,
        }
        for recipe in accessible_saved
    ]


@app.get("/api/users/me/cookbook")
def get_my_cookbook(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    owned_recipes = (
        db.query(Recipe)
        .options(defer(Recipe.image_url))
        .filter(Recipe.owner_id == current_user.id)
        .order_by(desc(Recipe.created_at))
        .all()
    )
    saved_ids = {r.id for r in current_user.saved_recipes}

    items = []
    seen_ids = set()

    for r in owned_recipes:
        seen_ids.add(r.id)
        items.append(
            {
                "id": r.id,
                "title": r.title,
                "category": r.category,
                "owner_id": r.owner_id,
                "owner_username": current_user.public_name,
                "visibility": r.visibility or "private",
                "public_request_status": r.public_request_status or ("approved" if r.visibility == "public" else "none"),
                "public_review_note": r.public_review_note,
                "share_token": r.share_token,
                "is_mine": True,
                "is_saved": r.id in saved_ids,
                "parent_recipe_id": r.parent_recipe_id,
                "variations_count": len(r.variations) if r.variations is not None else 0,
                "created_at": r.created_at,
            }
        )

    for r in current_user.saved_recipes:
        if r.id in seen_ids:
            continue
        if r.visibility not in ("public", "unlisted"):
            continue
        seen_ids.add(r.id)
        items.append(
            {
                "id": r.id,
                "title": r.title,
                "category": r.category,
                "owner_id": r.owner_id,
                "owner_username": r.owner.public_name if r.owner else None,
                "visibility": r.visibility,
                "public_request_status": "approved" if r.visibility == "public" else "none",
                "public_review_note": None,
                "share_token": r.share_token if r.visibility == "unlisted" else None,
                "is_mine": False,
                "is_saved": True,
                "parent_recipe_id": r.parent_recipe_id,
                "variations_count": len(r.variations) if r.variations is not None else 0,
                "created_at": r.created_at,
            }
        )

    return items


@app.post("/api/recipes/{recipe_id}/view")
def increment_recipe_view(
    recipe_id: int,
    share: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: Optional[User] = Depends(get_optional_current_user),
):
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    if not can_view_recipe(recipe, current_user, share):
        raise HTTPException(status_code=403, detail="Not authorized")

    if recipe.views is None:
        recipe.views = 0
    recipe.views += 1
    db.commit()
    return {"message": "View counted!", "new_views": recipe.views}


class CacheControlMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        response = await call_next(request)
        if request.url.path.startswith(("/assets/", "/uploads/")):
            response.headers["Cache-Control"] = "public, max-age=2592000, immutable"
        return response


app.add_middleware(CacheControlMiddleware)


# --- ADMIN DASHBOARD ---
def get_admin_user(current_user: User = Depends(get_current_user)):
    if not current_user.is_admin:
        raise HTTPException(status_code=403, detail="Admin privileges required")
    return current_user


@app.get("/api/admin/recipes")
def get_admin_recipes(
    skip: int = 0,
    limit: int = 50,
    search: Optional[str] = None,
    category: Optional[str] = None,
    visibility: Optional[str] = None,
    sort_by: str = "created_at",
    order: str = "desc",
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_admin_user),
):
    query = db.query(Recipe).options(defer(Recipe.image_url))

    if search:
        query = query.filter(Recipe.title.ilike(f"%{search}%"))
    if category and category != "all":
        query = query.filter(Recipe.category == category)
    if visibility and visibility != "all":
        if visibility == "pending_public":
            query = query.filter(Recipe.public_request_status == "pending")
        else:
            query = query.filter(Recipe.visibility == visibility)

    if sort_by == "views":
        query = query.order_by(desc(Recipe.views) if order == "desc" else asc(Recipe.views))
    elif sort_by == "title":
        query = query.order_by(desc(Recipe.title) if order == "desc" else asc(Recipe.title))
    else:
        query = query.order_by(desc(Recipe.created_at) if order == "desc" else asc(Recipe.created_at))

    total = query.count()
    recipes = query.offset(skip).limit(limit).all()
    pending_requests_count = db.query(Recipe).filter(Recipe.public_request_status == "pending").count()

    return {
        "total": total,
        "pending_requests_count": pending_requests_count,
        "recipes": [
            {
                "id": r.id,
                "title": r.title,
                "category": r.category,
                "visibility": r.visibility or "public",
                "public_request_status": r.public_request_status or ("approved" if r.visibility == "public" else "none"),
                "parent_recipe_id": r.parent_recipe_id,
                "variations_count": len(r.variations) if r.variations is not None else 0,
                "views": r.views,
                "owner": r.owner.public_name if r.owner else "Unknown",
                "created_at": r.created_at,
            }
            for r in recipes
        ],
    }


@app.get("/api/admin/public-requests")
def get_admin_public_requests(
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_admin_user),
):
    pending_recipes = (
        db.query(Recipe)
        .filter(Recipe.public_request_status == "pending")
        .order_by(asc(Recipe.public_requested_at), asc(Recipe.id))
        .all()
    )

    items = []
    for r in pending_recipes:
        ordered_instructions = sorted(r.instructions, key=lambda inst: inst.step_number or 0)
        items.append(
            {
                "id": r.id,
                "title": r.title,
                "category": r.category,
                "visibility": r.visibility or "private",
                "public_request_status": r.public_request_status,
                "public_requested_at": r.public_requested_at,
                "created_at": r.created_at,
                "owner_id": r.owner_id,
                "owner": r.owner.public_name if r.owner else "Unknown",
                "owner_email": r.owner.email if r.owner else None,
                "image_url": r.image_url,
                "ingredients": [{"item": i.item, "amount": i.amount} for i in r.ingredients],
                "instructions": [inst.instruction_text for inst in ordered_instructions],
            }
        )

    return {
        "total": len(items),
        "requests": items,
    }


@app.post("/api/admin/recipes/{recipe_id}/review")
def admin_review_public_request(
    recipe_id: int,
    payload: AdminRecipeReviewRequest,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_admin_user),
):
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    action = (payload.action or "").strip().lower()
    if action == "approve":
        if payload.category and payload.category.strip():
            cleaned_cat = CONTROL_AND_TAG_RE.sub("", payload.category).strip()
            if 0 < len(cleaned_cat) <= 60:
                recipe.category = cleaned_cat

        recipe.visibility = "public"
        recipe.public_request_status = "approved"
        recipe.public_review_note = None
        db.commit()
        return {
            "message": "המתכון אושר ופורסם במאגר הציבורי",
            "recipe_id": recipe.id,
            "visibility": recipe.visibility,
            "public_request_status": recipe.public_request_status,
            "category": recipe.category,
        }

    if action == "reject":
        cleaned_note = CONTROL_AND_TAG_RE.sub("", (payload.note or "")).strip()[:300] or None
        if recipe.visibility == "public":
            recipe.visibility = "private"
        recipe.public_request_status = "rejected"
        recipe.public_review_note = cleaned_note
        db.commit()
        return {
            "message": "בקשת הפרסום נדחתה",
            "recipe_id": recipe.id,
            "visibility": recipe.visibility,
            "public_request_status": recipe.public_request_status,
            "public_review_note": recipe.public_review_note,
        }

    raise HTTPException(status_code=400, detail="פעולה לא תקינה (נדרש approve או reject)")


@app.patch("/api/admin/recipes/{recipe_id}/visibility")
def admin_set_recipe_visibility(
    recipe_id: int,
    payload: VisibilityUpdate,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_admin_user),
):
    recipe = db.query(Recipe).filter(Recipe.id == recipe_id).first()
    if not recipe:
        raise HTTPException(status_code=404, detail="Recipe not found")

    recipe.visibility = normalize_visibility(payload.visibility)
    if recipe.visibility == "unlisted":
        ensure_share_token(recipe, db)

    if recipe.visibility == "public":
        recipe.public_request_status = "approved"
        recipe.public_review_note = None
    else:
        recipe.public_request_status = "none"
        recipe.public_requested_at = None
        recipe.public_review_note = None

    db.commit()
    return {
        "message": "Recipe visibility updated by admin",
        "recipe_id": recipe.id,
        "visibility": recipe.visibility,
        "public_request_status": recipe.public_request_status,
    }


@app.get("/api/admin/users")
def get_admin_users(db: Session = Depends(get_db), admin_user: User = Depends(get_admin_user)):
    users = db.query(User).order_by(asc(User.id)).all()
    return [
        {
            "id": u.id,
            "username": u.username,
            "email": u.email,
            "first_name": u.first_name or "",
            "last_name": u.last_name or "",
            "display_name": u.display_name or "",
            "public_name": u.public_name,
            "auth_provider": u.auth_provider,
            "is_admin": bool(u.is_admin),
            "is_active": bool(u.is_active),
            "created_at": u.created_at,
            "recipe_count": len(u.recipes),
        }
        for u in users
    ]


@app.patch("/api/admin/users/{user_id}/active")
def admin_toggle_user_active(
    user_id: int,
    payload: AdminUserStatusUpdate,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_admin_user),
):
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    if user.is_admin:
        raise HTTPException(status_code=403, detail="Cannot suspend an admin user")

    user.is_active = bool(payload.is_active)
    db.commit()
    return {
        "message": "User status updated",
        "user_id": user.id,
        "is_active": user.is_active,
    }


@app.delete("/api/admin/users/{user_id}")
def delete_user(user_id: int, db: Session = Depends(get_db), admin_user: User = Depends(get_admin_user)):
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    if user.is_admin:
        raise HTTPException(status_code=403, detail="Cannot delete an admin user")

    recipes = db.query(Recipe).filter(Recipe.owner_id == user_id).all()
    for r in recipes:
        db.query(Recipe).filter(Recipe.parent_recipe_id == r.id).update(
            {"parent_recipe_id": None}, synchronize_session=False
        )
        db.delete(r)

    db.delete(user)
    db.commit()
    return {"message": "User and their recipes deleted successfully"}


@app.get("/api/admin/reports")
def get_admin_reports(db: Session = Depends(get_db), admin_user: User = Depends(get_admin_user)):
    reports = (
        db.query(RecipeReport)
        .filter(RecipeReport.status == "open")
        .order_by(asc(RecipeReport.created_at))
        .all()
    )
    items = []
    for rep in reports:
        rec = db.query(Recipe).filter(Recipe.id == rep.recipe_id).first()
        reporter = db.query(User).filter(User.id == rep.reporter_id).first() if rep.reporter_id else None
        items.append(
            {
                "id": rep.id,
                "recipe_id": rep.recipe_id,
                "recipe_title": rec.title if rec else "(מתכון שנמחק)",
                "recipe_category": rec.category if rec else "",
                "recipe_owner": rec.owner.public_name if (rec and rec.owner) else "Unknown",
                "reporter_name": reporter.public_name if reporter else "משתמש",
                "reason": rep.reason,
                "created_at": rep.created_at,
            }
        )
    return {"total": len(items), "reports": items}


@app.post("/api/admin/reports/{report_id}/resolve")
def resolve_admin_report(
    report_id: int,
    payload: AdminReportResolveRequest,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_admin_user),
):
    rep = db.query(RecipeReport).filter(RecipeReport.id == report_id).first()
    if not rep:
        raise HTTPException(status_code=404, detail="Report not found")

    action = (payload.action or "").strip().lower()
    if action == "unpublish":
        rec = db.query(Recipe).filter(Recipe.id == rep.recipe_id).first()
        if rec:
            rec.visibility = "private"
            rec.public_request_status = "none"
            rec.public_requested_at = None
        db.query(RecipeReport).filter(
            RecipeReport.recipe_id == rep.recipe_id,
            RecipeReport.status == "open",
        ).update({"status": "resolved"}, synchronize_session=False)
        db.commit()
        return {"message": "המתכון הועבר לפרטי והדיווח נסגר", "status": "resolved"}

    if action == "dismiss":
        rep.status = "dismissed"
        db.commit()
        return {"message": "הדיווח נדחה ונסגר", "status": "dismissed"}

    raise HTTPException(status_code=400, detail="Invalid action (expected 'dismiss' or 'unpublish')")


@app.get("/api/admin/flags")
def get_admin_flags(db: Session = Depends(get_db), admin_user: User = Depends(get_admin_user)):
    flags = db.query(FeatureFlag).order_by(asc(FeatureFlag.key)).all()
    return [
        {
            "key": f.key,
            "enabled": bool(f.enabled),
            "description": f.description,
            "updated_at": f.updated_at,
        }
        for f in flags
    ]


@app.patch("/api/admin/flags/{flag_key}")
def update_admin_flag(
    flag_key: str,
    payload: FeatureFlagUpdateRequest,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_admin_user),
):
    flag = db.query(FeatureFlag).filter(FeatureFlag.key == flag_key).first()
    if not flag:
        raise HTTPException(status_code=404, detail="Feature flag not found")
    flag.enabled = bool(payload.enabled)
    flag.updated_at = datetime.utcnow()
    db.commit()
    return {"key": flag.key, "enabled": bool(flag.enabled), "description": flag.description}


@app.get("/api/admin/analytics")
def get_admin_analytics(db: Session = Depends(get_db), admin_user: User = Depends(get_admin_user)):
    now = datetime.utcnow()
    since_7d = now - timedelta(days=7)
    since_30d = now - timedelta(days=30)

    event_keys = ("scan_started", "scan_succeeded", "recipe_created", "public_requested")
    counts_7d = {}
    counts_30d = {}
    for k in event_keys:
        counts_7d[k] = (
            db.query(AppEvent)
            .filter(AppEvent.event_type == k, AppEvent.created_at >= since_7d)
            .count()
        )
        counts_30d[k] = (
            db.query(AppEvent)
            .filter(AppEvent.event_type == k, AppEvent.created_at >= since_30d)
            .count()
        )

    return {
        "totals": {
            "users": db.query(User).count(),
            "recipes": db.query(Recipe).count(),
            "public_recipes": db.query(Recipe).filter(Recipe.visibility == "public").count(),
            "pending_requests": db.query(Recipe).filter(Recipe.public_request_status == "pending").count(),
            "open_reports": db.query(RecipeReport).filter(RecipeReport.status == "open").count(),
        },
        "last_7_days": counts_7d,
        "last_30_days": counts_30d,
    }


# --- SERVE FRONTEND, DYNAMIC OG PREVIEWS & ERROR HANDLERS ---
NOT_FOUND_PAGE = os.path.join(FRONTEND_DIR, "views", "404.html")
INDEX_PAGE = os.path.join(FRONTEND_DIR, "views", "index.html")
VIEW_RECIPE_PAGE = os.path.join(FRONTEND_DIR, "views", "view-recipe.html")
STATIC_ASSET_EXTS = (".js", ".css", ".png", ".jpg", ".jpeg", ".svg", ".webp", ".woff", ".woff2", ".otf", ".eot", ".ico", ".json")


def _render_home_html(request: Request, db: Session) -> HTMLResponse:
    with open(INDEX_PAGE, "r", encoding="utf-8") as f:
        html_content = f.read()

    base_url = str(request.base_url).rstrip("/")
    canonical_tag = f'<link rel="canonical" href="{html_lib.escape(base_url, quote=True)}/">'
    if "<!-- CANONICAL_PLACEHOLDER -->" in html_content:
        html_content = html_content.replace("<!-- CANONICAL_PLACEHOLDER -->", canonical_tag, 1)

    public_recipes = (
        db.query(Recipe)
        .options(defer(Recipe.image_url))
        .filter(Recipe.visibility == "public")
        .order_by(desc(Recipe.created_at))
        .limit(6)
        .all()
    )

    if public_recipes:
        cards = []
        for r in public_recipes:
            safe_title = html_lib.escape(r.title or "")
            safe_cat = html_lib.escape(r.category or "")
            author_name = html_lib.escape(r.owner.public_name) if r.owner else "קהילת ספר המתכונים"
            cards.append(
                f'<article class="recipe-card">'
                f'<a href="/views/view-recipe.html?id={r.id}" style="text-decoration:none;color:inherit;display:block;">'
                f'<h3>{safe_title}</h3>'
                f'<p>{safe_cat} · מאת {author_name}</p>'
                f'</a></article>'
            )
        ssr_block = "\n                ".join(cards)
    else:
        ssr_block = (
            '<div class="empty-state-card">'
            '<h3>ספר המתכונים הקהילתי</h3>'
            '<p>גלו מתכונים ביתיים לפי קטגוריות, סרקו מחברות מתכונים ב-AI ושמרו את המתכונים האהובים עליכם.</p>'
            '</div>'
        )

    if "<!-- SSR_PUBLIC_RECIPES_PLACEHOLDER -->" in html_content:
        html_content = html_content.replace("<!-- SSR_PUBLIC_RECIPES_PLACEHOLDER -->", ssr_block, 1)

    return HTMLResponse(content=html_content, headers={"Cache-Control": "no-cache"})


@app.api_route("/", methods=["GET", "HEAD"])
def serve_root_home(request: Request, db: Session = Depends(get_db)):
    return _render_home_html(request, db)


@app.get("/views/index.html")
def redirect_legacy_index(request: Request):
    query = request.url.query
    target = f"/?{query}" if query else "/"
    return RedirectResponse(url=target, status_code=301)


@app.get("/views/view-recipe.html")
def serve_view_recipe_with_og_tags(
    request: Request,
    id: Optional[int] = None,
    share: Optional[str] = None,
    db: Session = Depends(get_db),
):
    with open(VIEW_RECIPE_PAGE, "r", encoding="utf-8") as f:
        html_content = f.read()

    base_url = str(request.base_url).rstrip("/")
    og_title = "מתכונים"
    og_desc = "שמור מתכונים משפחתיים, סרוק מחברות ושתף עם האהובים עליך"
    og_image = f"{base_url}/assets/icon_512.png"
    canonical_url = f"{base_url}/views/view-recipe.html?id={id}" if id is not None else f"{base_url}/views/view-recipe.html"
    json_ld_block = ""

    ssr_title = ""
    ssr_category = ""
    ssr_image_tag = '<img id="view-recipe-image" style="display: none; width: 100%; height: 400px; object-fit: cover; border-radius: 2px; margin-bottom: 40px; box-shadow: 0 4px 12px rgba(0,0,0,0.08);" alt="תמונת המנה">'
    ssr_ingredients = '<li style="list-style:none;"><div class="skeleton-line medium"></div></li>'
    ssr_instructions = '<li style="list-style:none;"><div class="skeleton-line"></div></li>'

    if id is not None:
        recipe = db.query(Recipe).filter(Recipe.id == id).first()
        if recipe:
            is_public_or_valid_share = (
                recipe.visibility == "public"
                or (
                    recipe.visibility == "unlisted"
                    and share
                    and recipe.share_token
                    and secrets.compare_digest(share, recipe.share_token)
                )
            )
            if is_public_or_valid_share:
                og_title = f"{recipe.title} — מתכונים"
                author_name = recipe.owner.public_name if recipe.owner else None
                author = f" · מאת {author_name}" if author_name else ""
                ing_preview = ", ".join(
                    (i.item or "").strip() for i in recipe.ingredients[:4] if (i.item or "").strip()
                )
                og_desc = (
                    f"מתכון {recipe.title} ({recipe.category}{author})"
                    + (f" — מצרכים: {ing_preview}" if ing_preview else "")
                )
                if recipe.image_url:
                    if recipe.image_url.startswith(("http://", "https://")):
                        og_image = recipe.image_url
                    elif recipe.image_url.startswith(("/uploads/", "/assets/")):
                        og_image = f"{base_url}{recipe.image_url}"

                if recipe.visibility == "public":
                    ordered_inst = sorted(recipe.instructions, key=lambda inst: inst.step_number or 0)
                    ld_obj = {
                        "@context": "https://schema.org",
                        "@type": "Recipe",
                        "name": recipe.title,
                        "recipeCategory": recipe.category,
                        "image": [og_image],
                        "author": {"@type": "Person", "name": author_name or "ספר המתכונים"},
                        "recipeIngredient": [
                            f"{i.amount} {i.item}".strip() for i in recipe.ingredients
                        ],
                        "recipeInstructions": [
                            {"@type": "HowToStep", "text": inst.instruction_text} for inst in ordered_inst
                        ],
                    }
                    safe_ld = json.dumps(ld_obj, ensure_ascii=False).replace("</", "<\\/")
                    json_ld_block = f'\n    <script type="application/ld+json">{safe_ld}</script>'

                    ssr_title = html_lib.escape(recipe.title or "")
                    ssr_category = html_lib.escape(f"{recipe.category}{author}")
                    if recipe.image_url and recipe.image_url.startswith(("http://", "https://", "/uploads/", "/assets/")):
                        safe_src = html_lib.escape(recipe.image_url, quote=True)
                        ssr_image_tag = (
                            f'<img id="view-recipe-image" src="{safe_src}" '
                            f'style="display: block; width: 100%; height: 400px; object-fit: cover; border-radius: 2px; margin-bottom: 40px; box-shadow: 0 4px 12px rgba(0,0,0,0.08);" '
                            f'alt="{html_lib.escape(recipe.title or "תמונת המנה", quote=True)}">'
                        )
                    ssr_ingredients = "\n                ".join(
                        f"<li>{html_lib.escape(f'{i.amount} {i.item}'.strip())}</li>"
                        for i in recipe.ingredients
                    ) or "<li>אין מצרכים רשומים</li>"
                    ssr_instructions = "\n                ".join(
                        f"<li>{html_lib.escape(inst.instruction_text or '')}</li>"
                        for inst in ordered_inst
                    ) or "<li>אין הוראות הכנה רשומות</li>"

    safe_title = html_lib.escape(og_title, quote=True)
    safe_desc = html_lib.escape(og_desc, quote=True)
    safe_img = html_lib.escape(og_image, quote=True)
    safe_url = html_lib.escape(str(request.url), quote=True)
    safe_canonical = html_lib.escape(canonical_url, quote=True)

    og_block = (
        f'<meta name="description" content="{safe_desc}">\n'
        f'    <link rel="canonical" href="{safe_canonical}">\n'
        f'    <meta property="og:type" content="article">\n'
        f'    <meta property="og:title" content="{safe_title}">\n'
        f'    <meta property="og:description" content="{safe_desc}">\n'
        f'    <meta property="og:image" content="{safe_img}">\n'
        f'    <meta property="og:url" content="{safe_url}">\n'
        f'    <meta name="twitter:card" content="summary_large_image">\n'
        f'    <meta name="twitter:title" content="{safe_title}">\n'
        f'    <meta name="twitter:description" content="{safe_desc}">\n'
        f'    <meta name="twitter:image" content="{safe_img}">'
        f'{json_ld_block}'
    )

    html_content = re.sub(r"<title>.*?</title>", f"<title>{safe_title}</title>", html_content, count=1)
    if "<!-- OG_META_PLACEHOLDER -->" in html_content:
        html_content = html_content.replace("<!-- OG_META_PLACEHOLDER -->", og_block, 1)
    else:
        html_content = html_content.replace("</head>", f"    {og_block}\n</head>", 1)

    html_content = html_content.replace("<!-- SSR_RECIPE_TITLE -->", ssr_title, 1)
    html_content = html_content.replace("<!-- SSR_RECIPE_CATEGORY -->", ssr_category, 1)
    html_content = html_content.replace("<!-- SSR_RECIPE_IMAGE -->", ssr_image_tag, 1)
    html_content = html_content.replace("<!-- SSR_RECIPE_INGREDIENTS -->", ssr_ingredients, 1)
    html_content = html_content.replace("<!-- SSR_RECIPE_INSTRUCTIONS -->", ssr_instructions, 1)

    return HTMLResponse(content=html_content, headers={"Cache-Control": "no-cache"})


@app.exception_handler(StarletteHTTPException)
async def custom_http_exception_handler(request: Request, exc: StarletteHTTPException):
    path = request.url.path or ""
    if (
        exc.status_code == 404
        and not path.startswith("/api/")
        and not path.lower().endswith(STATIC_ASSET_EXTS)
        and os.path.exists(NOT_FOUND_PAGE)
    ):
        return FileResponse(NOT_FOUND_PAGE, status_code=404)
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail},
        headers=getattr(exc, "headers", None),
    )


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    logger.exception("Unhandled error on %s %s", request.method, request.url.path)
    if (request.url.path or "").startswith("/api/"):
        return JSONResponse(
            status_code=500,
            content={"detail": "אירעה שגיאה בלתי צפויה בשרת. אנא נסה שוב בעוד רגע."},
        )
    return HTMLResponse(
        status_code=500,
        content=(
            '<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="UTF-8">'
            '<meta name="viewport" content="width=device-width, initial-scale=1.0">'
            '<title>שגיאת שרת — מתכונים</title></head>'
            '<body style="font-family:Heebo,sans-serif;text-align:center;padding:60px 20px;">'
            '<h1>אופס, אירעה שגיאה זמנית בשרת</h1>'
            '<p>אנא נסה לרענן את העמוד או לחזור לעמוד הראשי.</p>'
            '<a href="/views/index.html" style="display:inline-block;margin-top:16px;padding:10px 22px;'
            'background:#1a1a1a;color:#fff;text-decoration:none;border-radius:999px;">חזרה לעמוד הראשי</a>'
            '</body></html>'
        ),
    )


@app.get("/robots.txt", response_class=PlainTextResponse)
def robots_txt(request: Request):
    base_url = str(request.base_url).rstrip("/")
    body = (
        "User-agent: *\n"
        "Allow: /\n"
        "Disallow: /api/\n"
        "Disallow: /views/admin.html\n"
        "Disallow: /views/profile.html\n"
        "Disallow: /views/edit-recipe.html\n"
        f"Sitemap: {base_url}/sitemap.xml\n"
    )
    return PlainTextResponse(
        content=body,
        headers={"Cache-Control": "public, max-age=60, stale-while-revalidate=300"},
    )


@app.get("/sitemap.xml")
def sitemap_xml(request: Request, db: Session = Depends(get_db)):
    base_url = str(request.base_url).rstrip("/")
    static_urls = [
        f"{base_url}/",
        f"{base_url}/views/accessibility.html",
        f"{base_url}/views/privacy.html",
        f"{base_url}/views/terms.html",
    ]
    public_recipes = (
        db.query(Recipe.id, Recipe.created_at)
        .filter(Recipe.visibility == "public")
        .order_by(desc(Recipe.created_at))
        .all()
    )

    entries = [f"  <url><loc>{html_lib.escape(u)}</loc></url>" for u in static_urls]
    for rid, created_at in public_recipes:
        lastmod = f"<lastmod>{created_at.strftime('%Y-%m-%d')}</lastmod>" if created_at else ""
        entries.append(
            f"  <url><loc>{html_lib.escape(f'{base_url}/views/view-recipe.html?id={rid}')}</loc>{lastmod}</url>"
        )

    xml_body = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        + "\n".join(entries)
        + "\n</urlset>\n"
    )
    return Response(
        content=xml_body,
        media_type="application/xml",
        headers={"Cache-Control": "public, max-age=60, stale-while-revalidate=300"},
    )


app.mount("/uploads", StaticFiles(directory=UPLOADS_DIR), name="uploads")
app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
app.mount("/views", StaticFiles(directory=os.path.join(FRONTEND_DIR, "views"), html=True), name="views")
app.mount("/assets", StaticFiles(directory=os.path.join(FRONTEND_DIR, "assets")), name="assets")
