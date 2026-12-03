"""
Cryptographic primitives for Niveshak Auth using Python standard library only.

Provides:
- PBKDF2-HMAC-SHA256 salted hashing for short-lived OTP codes
- HS256 JWT token generation and verification (zero external JWT dependencies)
- Signed OAuth CSRF state tokens
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import time
from pathlib import Path
from typing import Any, Dict, Optional

_CACHED_SECRET: Optional[str] = None


def _get_jwt_secret() -> str:
    """Resolve JWT signing secret from env or persisted local secret file."""
    global _CACHED_SECRET
    env_secret = os.getenv("JWT_SECRET", "").strip()
    if env_secret:
        return env_secret
    if _CACHED_SECRET:
        return _CACHED_SECRET

    is_vercel = bool(os.getenv("VERCEL"))
    secret_path = Path("/tmp/.niveshak_jwt_secret") if is_vercel else Path("data_store/.jwt_secret")
    try:
        if secret_path.exists():
            val = secret_path.read_text(encoding="utf-8").strip()
            if val:
                _CACHED_SECRET = val
                return val
        secret_path.parent.mkdir(parents=True, exist_ok=True)
        val = secrets.token_urlsafe(48)
        secret_path.write_text(val, encoding="utf-8")
        _CACHED_SECRET = val
        return val
    except Exception:
        _CACHED_SECRET = secrets.token_urlsafe(48)
        return _CACHED_SECRET


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode((data + padding).encode("ascii"))


def hash_otp(code: str) -> str:
    """Hash a 6-digit OTP with a random 16-byte salt using PBKDF2-SHA256."""
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", code.encode("utf-8"), salt, 100_000)
    return f"{salt.hex()}:{digest.hex()}"


def verify_otp_hash(code: str, stored: str) -> bool:
    """Verify a submitted OTP against a stored salted PBKDF2 hash."""
    try:
        salt_hex, digest_hex = stored.split(":", 1)
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(digest_hex)
    except Exception:
        return False
    candidate = hashlib.pbkdf2_hmac("sha256", code.encode("utf-8"), salt, 100_000)
    return hmac.compare_digest(candidate, expected)


def create_access_token(payload: Dict[str, Any], expires_in_sec: int = 7 * 86400) -> str:
    """Create an HS256-signed JWT access token."""
    now = int(time.time())
    header = {"alg": "HS256", "typ": "JWT"}
    body = {
        **payload,
        "iat": now,
        "exp": now + expires_in_sec,
    }
    h_enc = _b64url_encode(json.dumps(header, separators=(",", ":")).encode("utf-8"))
    b_enc = _b64url_encode(json.dumps(body, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{h_enc}.{b_enc}".encode("ascii")
    sig = hmac.new(_get_jwt_secret().encode("utf-8"), signing_input, hashlib.sha256).digest()
    return f"{h_enc}.{b_enc}.{_b64url_encode(sig)}"


def decode_access_token(token: str) -> Optional[Dict[str, Any]]:
    """Verify and decode an HS256 JWT token; return None if invalid or expired."""
    if not token or token.count(".") != 2:
        return None
    try:
        h_enc, b_enc, s_enc = token.split(".", 2)
        signing_input = f"{h_enc}.{b_enc}".encode("ascii")
        expected_sig = hmac.new(_get_jwt_secret().encode("utf-8"), signing_input, hashlib.sha256).digest()
        actual_sig = _b64url_decode(s_enc)
        if not hmac.compare_digest(expected_sig, actual_sig):
            return None
        payload = json.loads(_b64url_decode(b_enc).decode("utf-8"))
        if int(payload.get("exp", 0)) < int(time.time()):
            return None
        return payload
    except Exception:
        return None
