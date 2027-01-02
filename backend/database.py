from datetime import datetime
import os

from sqlalchemy import create_engine, event, Column, Integer, String, ForeignKey, Boolean, Table, DateTime, inspect, text
from sqlalchemy.orm import declarative_base, sessionmaker, relationship

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_DB_PATH = os.path.join(BASE_DIR, "recipes.db")
SQLALCHEMY_DATABASE_URL = os.getenv("COOKBOOK_DB_URL", f"sqlite:///{DEFAULT_DB_PATH}")
IS_SQLITE = SQLALCHEMY_DATABASE_URL.startswith("sqlite")

engine = create_engine(
    SQLALCHEMY_DATABASE_URL,
    connect_args={"check_same_thread": False} if IS_SQLITE else {},
)

if IS_SQLITE:
    @event.listens_for(engine, "connect")
    def _configure_sqlite_pragmas(dbapi_connection, _connection_record):
        try:
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute("PRAGMA synchronous=NORMAL")
            cursor.execute("PRAGMA busy_timeout=5000")
            cursor.close()
        except Exception:
            pass
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

Base = declarative_base()

VALID_VISIBILITIES = ("private", "unlisted", "public")
VALID_PUBLIC_REQUEST_STATUSES = ("none", "pending", "approved", "rejected")

DEFAULT_FEATURE_FLAGS = (
    ("ai_scanning_enabled", True, "סריקת מתכונים מתמונה בעזרת AI"),
    ("public_requests_enabled", True, "הגשת בקשות לפרסום מתכונים במאגר הציבורי"),
    ("registration_enabled", True, "פתיחת הרשמה למשתמשים חדשים"),
)

saved_recipes_table = Table(
    'saved_recipes',
    Base.metadata,
    Column('user_id', Integer, ForeignKey('users.id'), primary_key=True),
    Column('recipe_id', Integer, ForeignKey('recipes.id'), primary_key=True)
)

class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    username = Column(String, unique=True, nullable=True, index=True)
    email = Column(String, unique=True, nullable=True, index=True)
    hashed_password = Column(String, nullable=True)
    first_name = Column(String, nullable=True)
    last_name = Column(String, nullable=True)
    display_name = Column(String, nullable=True)  # Optional Kitchen Name
    google_id = Column(String, unique=True, nullable=True, index=True)
    avatar_url = Column(String, nullable=True)
    is_admin = Column(Boolean, default=False)
    is_active = Column(Boolean, default=True, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)

    recipes = relationship("Recipe", back_populates="owner")
    saved_recipes = relationship("Recipe", secondary=saved_recipes_table, back_populates="saved_by")

    @property
    def full_name(self) -> str:
        first = (self.first_name or "").strip()
        last = (self.last_name or "").strip()
        return f"{first} {last}".strip()

    @property
    def public_name(self) -> str:
        """Public attribution name on recipes — never exposes raw email addresses."""
        kitchen = (self.display_name or "").strip()
        if kitchen:
            return kitchen
        full = self.full_name
        if full:
            return full
        uname = (self.username or "").strip()
        if uname and "@" not in uname:
            return uname
        if self.email and "@" in self.email:
            return self.email.split("@", 1)[0]
        return uname or "בשלן"

    @property
    def greeting_name(self) -> str:
        first = (self.first_name or "").strip()
        if first:
            return first
        return self.public_name

    @property
    def auth_provider(self) -> str:
        has_google = bool((self.google_id or "").strip())
        has_pw = bool((self.hashed_password or "").strip())
        if has_google and has_pw:
            return "google+password"
        if has_google:
            return "google"
        return "password"

    @property
    def needs_account_setup(self) -> bool:
        return not bool((self.email or "").strip())

class Recipe(Base):
    __tablename__ = "recipes"

    id = Column(Integer, primary_key=True, index=True)
    title = Column(String, index=True)
    category = Column(String, index=True)
    image_url = Column(String, nullable=True)
    owner_id = Column(Integer, ForeignKey("users.id"))
    visibility = Column(String, default="private", nullable=False, index=True)
    public_request_status = Column(String, default="none", nullable=False, index=True)
    public_requested_at = Column(DateTime, nullable=True)
    public_review_note = Column(String, nullable=True)
    share_token = Column(String, unique=True, nullable=True, index=True)
    parent_recipe_id = Column(Integer, ForeignKey("recipes.id", ondelete="SET NULL"), nullable=True, index=True)

    owner = relationship("User", back_populates="recipes")
    ingredients = relationship("Ingredient", back_populates="recipe", cascade="all, delete-orphan")
    instructions = relationship("Instruction", back_populates="recipe", cascade="all, delete-orphan")
    saved_by = relationship("User", secondary=saved_recipes_table, back_populates="saved_recipes")
    parent_recipe = relationship("Recipe", remote_side=[id], backref="variations")
    views = Column(Integer, default=0)
    created_at = Column(DateTime, default=datetime.utcnow)


def run_migrations(target_engine=engine):
    """Idempotently add hybrid-cookbook and user-profile columns to existing SQLite tables."""
    inspector = inspect(target_engine)
    table_names = set(inspector.get_table_names())
    if "recipes" not in table_names or "users" not in table_names:
        Base.metadata.create_all(bind=target_engine)
        table_names = set(inspect(target_engine).get_table_names())

    # 1. Migrate recipes table
    if "recipes" in table_names:
        existing_recipe_cols = {col["name"] for col in inspect(target_engine).get_columns("recipes")}
        with target_engine.begin() as conn:
            if "visibility" not in existing_recipe_cols:
                conn.execute(text("ALTER TABLE recipes ADD COLUMN visibility VARCHAR NOT NULL DEFAULT 'private'"))
                conn.execute(text("UPDATE recipes SET visibility = 'public'"))
                conn.execute(text("CREATE INDEX IF NOT EXISTS ix_recipes_visibility ON recipes (visibility)"))

            if "share_token" not in existing_recipe_cols:
                conn.execute(text("ALTER TABLE recipes ADD COLUMN share_token VARCHAR"))
                conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_recipes_share_token ON recipes (share_token)"))

            if "parent_recipe_id" not in existing_recipe_cols:
                conn.execute(text("ALTER TABLE recipes ADD COLUMN parent_recipe_id INTEGER REFERENCES recipes(id)"))
                conn.execute(text("CREATE INDEX IF NOT EXISTS ix_recipes_parent_recipe_id ON recipes (parent_recipe_id)"))

            if "public_request_status" not in existing_recipe_cols:
                conn.execute(text("ALTER TABLE recipes ADD COLUMN public_request_status VARCHAR NOT NULL DEFAULT 'none'"))
                conn.execute(text("UPDATE recipes SET public_request_status = 'approved' WHERE visibility = 'public'"))
                conn.execute(text("CREATE INDEX IF NOT EXISTS ix_recipes_public_request_status ON recipes (public_request_status)"))

            if "public_requested_at" not in existing_recipe_cols:
                conn.execute(text("ALTER TABLE recipes ADD COLUMN public_requested_at DATETIME"))

            if "public_review_note" not in existing_recipe_cols:
                conn.execute(text("ALTER TABLE recipes ADD COLUMN public_review_note VARCHAR"))

    # 2. Migrate users table & smartly backfill first/last names for existing legacy users
    if "users" in table_names:
        existing_user_cols = {col["name"] for col in inspect(target_engine).get_columns("users")}
        with target_engine.begin() as conn:
            if "email" not in existing_user_cols:
                conn.execute(text("ALTER TABLE users ADD COLUMN email VARCHAR"))
                conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_users_email ON users (email)"))

            if "first_name" not in existing_user_cols:
                conn.execute(text("ALTER TABLE users ADD COLUMN first_name VARCHAR"))

            if "last_name" not in existing_user_cols:
                conn.execute(text("ALTER TABLE users ADD COLUMN last_name VARCHAR"))

            if "display_name" not in existing_user_cols:
                conn.execute(text("ALTER TABLE users ADD COLUMN display_name VARCHAR"))

            if "google_id" not in existing_user_cols:
                conn.execute(text("ALTER TABLE users ADD COLUMN google_id VARCHAR"))
                conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS ix_users_google_id ON users (google_id)"))

            if "avatar_url" not in existing_user_cols:
                conn.execute(text("ALTER TABLE users ADD COLUMN avatar_url VARCHAR"))

            if "is_active" not in existing_user_cols:
                conn.execute(text("ALTER TABLE users ADD COLUMN is_active BOOLEAN NOT NULL DEFAULT 1"))
            else:
                conn.execute(text("UPDATE users SET is_active = 1 WHERE is_active IS NULL"))

            if "created_at" not in existing_user_cols:
                conn.execute(text("ALTER TABLE users ADD COLUMN created_at DATETIME"))
                now_iso = datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")
                conn.execute(text("UPDATE users SET created_at = :now WHERE created_at IS NULL"), {"now": now_iso})

            # Backfill first_name / last_name from legacy username where missing
            legacy_rows = conn.execute(
                text(
                    "SELECT id, username, email FROM users "
                    "WHERE (first_name IS NULL OR TRIM(first_name) = '') AND username IS NOT NULL"
                )
            ).fetchall()
            for uid, uname, uemail in legacy_rows:
                raw = (uname or "").strip()
                if not raw:
                    continue
                if "@" in raw:
                    first_part = raw.split("@", 1)[0]
                    last_part = ""
                    if not uemail:
                        conn.execute(
                            text("UPDATE users SET email = :em WHERE id = :uid"),
                            {"em": raw.lower(), "uid": uid},
                        )
                else:
                    parts = raw.split(None, 1)
                    first_part = parts[0]
                    last_part = parts[1] if len(parts) > 1 else ""

                conn.execute(
                    text("UPDATE users SET first_name = :fn, last_name = :ln WHERE id = :uid"),
                    {"fn": first_part, "ln": last_part, "uid": uid},
                )

    # 3. Ensure Plan 2 tables exist & seed default feature flags
    Base.metadata.create_all(bind=target_engine)
    with target_engine.begin() as conn:
        now_iso = datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")
        for flag_key, default_enabled, desc_text in DEFAULT_FEATURE_FLAGS:
            exists = conn.execute(
                text("SELECT 1 FROM feature_flags WHERE key = :k"),
                {"k": flag_key},
            ).fetchone()
            if not exists:
                conn.execute(
                    text(
                        "INSERT INTO feature_flags (key, enabled, description, updated_at) "
                        "VALUES (:k, :en, :d, :now)"
                    ),
                    {"k": flag_key, "en": 1 if default_enabled else 0, "d": desc_text, "now": now_iso},
                )

    # 4. Ensure Stage 1 performance indexes exist (idempotent & safe on existing DBs)
    index_ddl = (
        "CREATE INDEX IF NOT EXISTS idx_recipes_vis_created ON recipes (visibility, created_at)",
        "CREATE INDEX IF NOT EXISTS idx_recipes_vis_views ON recipes (visibility, views)",
        "CREATE INDEX IF NOT EXISTS idx_recipes_vis_cat ON recipes (visibility, category)",
        "CREATE INDEX IF NOT EXISTS idx_recipes_owner ON recipes (owner_id)",
        "CREATE INDEX IF NOT EXISTS idx_recipes_pub_req ON recipes (public_request_status)",
        "CREATE INDEX IF NOT EXISTS idx_app_events_type_created ON app_events (event_type, created_at)",
        "CREATE INDEX IF NOT EXISTS idx_recipe_reports_status ON recipe_reports (status, recipe_id)",
    )
    with target_engine.begin() as conn:
        for ddl in index_ddl:
            conn.execute(text(ddl))


class Ingredient(Base):
    __tablename__ = "ingredients"

    id = Column(Integer, primary_key=True, index=True)
    item = Column(String, index=True)
    amount = Column(String)
    recipe_id = Column(Integer, ForeignKey("recipes.id"))

    recipe = relationship("Recipe", back_populates="ingredients")

class Instruction(Base):
    __tablename__ = "instructions"

    id = Column(Integer, primary_key=True, index=True)
    step_number = Column(Integer)
    instruction_text = Column(String)
    recipe_id = Column(Integer, ForeignKey("recipes.id"))

    recipe = relationship("Recipe", back_populates="instructions")


class PasswordResetToken(Base):
    __tablename__ = "password_reset_tokens"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    token_hash = Column(String, unique=True, nullable=False, index=True)
    expires_at = Column(DateTime, nullable=False)
    used = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)


class RecipeReport(Base):
    __tablename__ = "recipe_reports"

    id = Column(Integer, primary_key=True, index=True)
    recipe_id = Column(Integer, ForeignKey("recipes.id", ondelete="CASCADE"), nullable=False, index=True)
    reporter_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    reason = Column(String, nullable=False)
    status = Column(String, default="open", nullable=False, index=True)  # open | resolved | dismissed
    created_at = Column(DateTime, default=datetime.utcnow)


class FeatureFlag(Base):
    __tablename__ = "feature_flags"

    key = Column(String, primary_key=True)
    enabled = Column(Boolean, default=True, nullable=False)
    description = Column(String, nullable=False)
    updated_at = Column(DateTime, default=datetime.utcnow)


class AppEvent(Base):
    __tablename__ = "app_events"

    id = Column(Integer, primary_key=True, index=True)
    event_type = Column(String, nullable=False, index=True)
    created_at = Column(DateTime, default=datetime.utcnow, index=True)