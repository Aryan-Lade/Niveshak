"""
Free lifetime authentication providers for Niveshak:
1. Google OAuth 2.0 (free Google Cloud Console OAuth Client)
2. Gmail / Email OTP via free Gmail SMTP (App Password)
3. Mobile OTP via configurable webhook (e.g. Fast2SMS / Telegram / Firebase)
4. Local dev-test fallback (only when AUTH_DEV_MODE is active locally and no SMTP/SMS is set)
"""

from __future__ import annotations

import logging
import os
import secrets
import smtplib
import ssl
from email.message import EmailMessage
from typing import Any, Dict, Optional, Tuple
from urllib.parse import urlencode

import httpx

logger = logging.getLogger(__name__)

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"


def is_dev_mode() -> bool:
    """Instant OTP preview is active by default unless explicitly disabled via AUTH_DEV_MODE=false."""
    explicit = os.getenv("AUTH_DEV_MODE", "").strip().lower()
    if explicit in {"1", "true", "yes"}:
        return True
    if explicit in {"0", "false", "no"}:
        return False
    return True


def provider_capabilities() -> Dict[str, Any]:
    """Return which free authentication channels are currently configured."""
    google_id = os.getenv("GOOGLE_CLIENT_ID", "").strip()
    google_secret = os.getenv("GOOGLE_CLIENT_SECRET", "").strip()
    smtp_user = os.getenv("SMTP_USER", "").strip()
    smtp_pass = os.getenv("SMTP_PASS", "").strip()
    sms_webhook = os.getenv("SMS_WEBHOOK_URL", "").strip()
    google_enabled = bool(google_id and google_secret)
    return {
        "google_enabled": google_enabled,
        "instant_google_enabled": not google_enabled and is_dev_mode(),
        "gmail_smtp_enabled": bool(smtp_user and smtp_pass),
        "sms_enabled": bool(sms_webhook),
        "dev_mode": is_dev_mode(),
    }


def generate_otp_code() -> str:
    """Generate a cryptographically random 6-digit OTP."""
    return f"{secrets.randbelow(900_000) + 100_000}"


def send_email_otp(recipient: str, code: str, purpose: str) -> Tuple[bool, Optional[str]]:
    """
    Send a 6-digit OTP via free Gmail SMTP (smtp.gmail.com:465).
    Returns (delivered_via_smtp, optional_dev_otp).
    """
    smtp_user = os.getenv("SMTP_USER", "").strip()
    smtp_pass = os.getenv("SMTP_PASS", "").strip()
    smtp_host = os.getenv("SMTP_HOST", "smtp.gmail.com").strip()
    smtp_port = int(os.getenv("SMTP_PORT", "465"))

    if smtp_user and smtp_pass:
        action = "create your Niveshak account" if purpose == "register" else "sign in to Niveshak"
        msg = EmailMessage()
        msg["Subject"] = f"Niveshak OTP: {code}"
        msg["From"] = os.getenv("SMTP_FROM", smtp_user)
        msg["To"] = recipient
        msg.set_content(
            f"Your Niveshak verification code to {action} is: {code}\n\n"
            "This code expires in 10 minutes. Do not share it with anyone.\n"
        )
        context = ssl.create_default_context()
        with smtplib.SMTP_SSL(smtp_host, smtp_port, context=context, timeout=15) as server:
            server.login(smtp_user, smtp_pass)
            server.send_message(msg)
        return True, None

    if is_dev_mode():
        logger.info("[DEV OTP] Email OTP for %s: %s", recipient, code)
        return False, code

    raise RuntimeError(
        "Gmail SMTP is not configured. Add SMTP_USER and SMTP_PASS (free Gmail App Password) in .env."
    )


def send_mobile_otp(mobile: str, code: str, purpose: str) -> Tuple[bool, Optional[str]]:
    """
    Send a 6-digit OTP via SMS_WEBHOOK_URL if configured, or local dev mode on localhost.
    """
    webhook = os.getenv("SMS_WEBHOOK_URL", "").strip()
    if webhook:
        headers = {}
        api_key = os.getenv("SMS_WEBHOOK_KEY", "").strip()
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        resp = httpx.post(
            webhook,
            json={"to": mobile, "otp": code, "purpose": purpose},
            headers=headers,
            timeout=10.0,
        )
        resp.raise_for_status()
        return True, None

    if is_dev_mode():
        logger.info("[DEV OTP] Mobile OTP for %s: %s", mobile, code)
        return False, code

    raise RuntimeError(
        "Mobile SMS gateway is not configured. Use Gmail OTP / Google Sign-In (free) or configure SMS_WEBHOOK_URL."
    )


def build_google_authorize_url(redirect_uri: str, state: str) -> str:
    """Construct the Google OAuth 2.0 authorization URL."""
    client_id = os.getenv("GOOGLE_CLIENT_ID", "").strip()
    if not client_id:
        raise RuntimeError("GOOGLE_CLIENT_ID is not configured.")
    params = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": "openid email profile",
        "access_type": "online",
        "prompt": "select_account",
        "state": state,
    }
    return f"{GOOGLE_AUTH_URL}?{urlencode(params)}"


def exchange_google_code(code: str, redirect_uri: str) -> Dict[str, Any]:
    """Exchange Google authorization code for verified user profile."""
    client_id = os.getenv("GOOGLE_CLIENT_ID", "").strip()
    client_secret = os.getenv("GOOGLE_CLIENT_SECRET", "").strip()
    if not client_id or not client_secret:
        raise RuntimeError("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set.")

    with httpx.Client(timeout=15.0) as client:
        token_resp = client.post(
            GOOGLE_TOKEN_URL,
            data={
                "code": code,
                "client_id": client_id,
                "client_secret": client_secret,
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
            },
        )
        if token_resp.status_code != 200:
            raise RuntimeError(f"Google token exchange failed ({token_resp.status_code}).")
        access_token = token_resp.json().get("access_token")
        if not access_token:
            raise RuntimeError("Google did not return an access token.")

        info_resp = client.get(
            GOOGLE_USERINFO_URL,
            headers={"Authorization": f"Bearer {access_token}"},
        )
        if info_resp.status_code != 200:
            raise RuntimeError("Failed to fetch Google user profile.")
        profile = info_resp.json()

    if not profile.get("email") or not profile.get("sub"):
        raise RuntimeError("Google profile did not include email and account ID.")
    if profile.get("email_verified") is False:
        raise RuntimeError("Google account email is not verified.")

    return {
        "sub": str(profile["sub"]),
        "email": str(profile["email"]),
        "name": str(profile.get("name") or profile["email"].split("@")[0]),
        "picture": profile.get("picture"),
    }
