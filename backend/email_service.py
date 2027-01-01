"""Transactional email helper supporting Resend API, SMTP, or local dev console fallback."""
from email.message import EmailMessage
import logging
import os
import smtplib

import requests

logger = logging.getLogger("cookbook.email")


def send_password_reset_email(to_email: str, reset_url: str, recipient_name: str = "") -> str:
    """Sends a Hebrew password reset email. Returns transport used: 'resend' | 'smtp' | 'console'."""
    greeting = f"שלום {recipient_name}," if recipient_name else "שלום,"
    subject = "איפוס סיסמה — ספר המתכונים"
    text_body = (
        f"{greeting}\n\n"
        f"התקבלה בקשה לאיפוס הסיסמה שלך בספר המתכונים.\n"
        f"לחץ על הקישור הבא כדי לבחור סיסמה חדשה (הקישור תקף ל-30 דקות):\n"
        f"{reset_url}\n\n"
        f"אם לא ביקשת לאפס את הסיסמה, ניתן להתעלם מהודעה זו."
    )
    html_body = f"""
    <div dir="rtl" style="font-family: Arial, Heebo, sans-serif; line-height: 1.6; color: #1a1a1a; max-width: 520px;">
        <h2 style="margin-bottom: 8px;">איפוס סיסמה — ספר המתכונים</h2>
        <p>{greeting}</p>
        <p>התקבלה בקשה לאיפוס הסיסמה שלך. לחץ על הכפתור למטה כדי לבחור סיסמה חדשה (הקישור תקף ל-30 דקות):</p>
        <p style="margin: 22px 0;">
            <a href="{reset_url}" style="display:inline-block; padding:12px 24px; background:#1a1a1a; color:#ffffff; text-decoration:none; border-radius:999px; font-weight:bold;">
                איפוס סיסמה
            </a>
        </p>
        <p style="font-size: 0.85rem; color: #666;">אם לא ביקשת לאפס את הסיסמה, ניתן להתעלם מהודעה זו בבטחה.</p>
    </div>
    """

    resend_key = os.getenv("RESEND_API_KEY", "").strip()
    from_addr = os.getenv("EMAIL_FROM", "").strip() or os.getenv("SMTP_USER", "").strip() or "no-reply@cookbook.local"

    if resend_key:
        resp = requests.post(
            "https://api.resend.com/emails",
            headers={"Authorization": f"Bearer {resend_key}", "Content-Type": "application/json"},
            json={
                "from": from_addr,
                "to": [to_email],
                "subject": subject,
                "text": text_body,
                "html": html_body,
            },
            timeout=10,
        )
        resp.raise_for_status()
        logger.info("Password reset email sent via Resend to %s", to_email)
        return "resend"

    smtp_host = os.getenv("SMTP_HOST", "").strip()
    smtp_user = os.getenv("SMTP_USER", "").strip()
    smtp_pass = os.getenv("SMTP_PASS", "").strip()
    smtp_port = int(os.getenv("SMTP_PORT", "587"))

    if smtp_host and smtp_user and smtp_pass:
        msg = EmailMessage()
        msg["Subject"] = subject
        msg["From"] = from_addr
        msg["To"] = to_email
        msg.set_content(text_body)
        msg.add_alternative(html_body, subtype="html")

        if smtp_port == 465:
            with smtplib.SMTP_SSL(smtp_host, smtp_port, timeout=10) as server:
                server.login(smtp_user, smtp_pass)
                server.send_message(msg)
        else:
            with smtplib.SMTP(smtp_host, smtp_port, timeout=10) as server:
                server.starttls()
                server.login(smtp_user, smtp_pass)
                server.send_message(msg)
        logger.info("Password reset email sent via SMTP to %s", to_email)
        return "smtp"

    # Dev/local fallback when no SMTP/Resend provider is configured yet
    logger.info("[DEV EMAIL FALLBACK] Password reset link for %s -> %s", to_email, reset_url)
    return "console"
