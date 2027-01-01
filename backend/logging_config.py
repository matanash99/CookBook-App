"""Structured rotating file + console logging with secret redaction and optional Sentry hook."""
import logging
from logging.handlers import RotatingFileHandler
import os
import re

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
LOGS_DIR = os.getenv("COOKBOOK_LOGS_DIR", "").strip() or os.path.join(BASE_DIR, "logs")

_SECRET_PATTERNS = [
    (re.compile(r"Bearer\s+[A-Za-z0-9\-._~+/]+=*", re.IGNORECASE), "Bearer [REDACTED]"),
    (re.compile(r"AIza[0-9A-Za-z\-_]{20,}"), "[REDACTED_GOOGLE_KEY]"),
]


class SecretRedactingFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        try:
            msg = record.getMessage()
            redacted = msg
            for pattern, repl in _SECRET_PATTERNS:
                redacted = pattern.sub(repl, redacted)
            if redacted != msg:
                record.msg = redacted
                record.args = ()
        except Exception:
            pass
        return True


def configure_logging() -> logging.Logger:
    logger = logging.getLogger("cookbook")
    if logger.handlers:
        return logger

    logger.setLevel(logging.INFO)
    os.makedirs(LOGS_DIR, exist_ok=True)

    formatter = logging.Formatter(
        "%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )
    redactor = SecretRedactingFilter()

    file_handler = RotatingFileHandler(
        os.path.join(LOGS_DIR, "cookbook.log"),
        maxBytes=5 * 1024 * 1024,
        backupCount=5,
        encoding="utf-8",
    )
    file_handler.setFormatter(formatter)
    file_handler.addFilter(redactor)

    stream_handler = logging.StreamHandler()
    stream_handler.setFormatter(formatter)
    stream_handler.addFilter(redactor)

    logger.addHandler(file_handler)
    logger.addHandler(stream_handler)

    # Optional Sentry error tracking when SENTRY_DSN is configured in backend/.env
    sentry_dsn = os.getenv("SENTRY_DSN", "").strip()
    if sentry_dsn:
        try:
            import sentry_sdk  # type: ignore

            sentry_sdk.init(dsn=sentry_dsn, traces_sample_rate=0.1)
            logger.info("Sentry error tracking enabled.")
        except ImportError:
            logger.warning("SENTRY_DSN is set, but sentry-sdk is not installed.")
        except Exception as exc:
            logger.warning("Failed to initialize Sentry: %s", exc)

    return logger
