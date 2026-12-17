"""
SQLite user and OTP challenge store for Niveshak Authentication.
"""

from __future__ import annotations

import datetime as dt
import os
import re
import sqlite3
import time
import uuid
from pathlib import Path
from typing import Any, Dict, Optional

from stock_engine.auth.security import hash_otp, verify_otp_hash

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def default_auth_db_path() -> Path:
    """Resolve auth database path for local or Vercel environments."""
    is_vercel = bool(os.getenv("VERCEL"))
    default_dir = Path("/tmp") if is_vercel else Path("data_store")
    return Path(os.getenv("AUTH_DB_PATH", default_dir / "auth.db"))


def normalize_identifier(channel: str, raw_value: str) -> str:
    """Normalize and validate an email address or Indian/E.164 mobile number."""
    val = raw_value.strip()
    if channel == "email":
        val = val.lower()
        if not EMAIL_RE.match(val):
            raise ValueError("Enter a valid email address (for example name@gmail.com).")
        return val
    if channel == "mobile":
        digits = re.sub(r"[^\d+]", "", val)
        if digits.startswith("0") and len(digits) == 11:
            digits = digits[1:]
        if not digits.startswith("+"):
            if len(digits) == 10 and digits[0] in "6789":
                digits = "+91" + digits
            elif len(digits) == 12 and digits.startswith("91"):
                digits = "+" + digits
            else:
                raise ValueError("Enter a valid 10-digit mobile number or +91 number.")
        elif len(re.sub(r"\D", "", digits)) < 10:
            raise ValueError("Enter a valid mobile number with country code.")
        return digits
    raise ValueError("Unsupported OTP channel. Choose 'email' or 'mobile'.")


class AuthStore:
    """Persisted SQLite store for users and single-use OTP challenges."""

    def __init__(self, db_path: Optional[Path] = None) -> None:
        self.db_path = Path(db_path) if db_path else default_auth_db_path()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    email TEXT UNIQUE,
                    mobile TEXT UNIQUE,
                    google_sub TEXT UNIQUE,
                    avatar_url TEXT,
                    auth_provider TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    last_login_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS otp_challenges (
                    id TEXT PRIMARY KEY,
                    channel TEXT NOT NULL,
                    identifier TEXT NOT NULL,
                    purpose TEXT NOT NULL,
                    name TEXT,
                    otp_hash TEXT NOT NULL,
                    expires_at INTEGER NOT NULL,
                    attempts INTEGER NOT NULL DEFAULT 0,
                    consumed INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL
                )
                """
            )
            conn.commit()

    @staticmethod
    def _row_to_user(row: Optional[sqlite3.Row]) -> Optional[Dict[str, Any]]:
        if row is None:
            return None
        return {
            "id": row["id"],
            "name": row["name"],
            "email": row["email"],
            "mobile": row["mobile"],
            "avatar_url": row["avatar_url"],
            "auth_provider": row["auth_provider"],
            "created_at": row["created_at"],
            "last_login_at": row["last_login_at"],
        }

    def get_user_by_id(self, user_id: str) -> Optional[Dict[str, Any]]:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
            return self._row_to_user(row)

    def get_user_by_identifier(self, channel: str, identifier: str) -> Optional[Dict[str, Any]]:
        col = "email" if channel == "email" else "mobile"
        with self._connect() as conn:
            row = conn.execute(f"SELECT * FROM users WHERE {col} = ?", (identifier,)).fetchone()
            return self._row_to_user(row)

    def upsert_google_user(
        self,
        google_sub: str,
        email: str,
        name: str,
        avatar_url: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Link or create a user from verified Google OAuth profile."""
        now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
        clean_email = email.strip().lower()
        clean_name = (name or clean_email.split("@")[0]).strip()[:60]
        with self._connect() as conn:
            existing = conn.execute(
                "SELECT * FROM users WHERE google_sub = ? OR email = ?",
                (google_sub, clean_email),
            ).fetchone()
            if existing:
                conn.execute(
                    """
                    UPDATE users
                    SET google_sub = COALESCE(google_sub, ?),
                        name = COALESCE(NULLIF(?, ''), name),
                        avatar_url = COALESCE(?, avatar_url),
                        last_login_at = ?
                    WHERE id = ?
                    """,
                    (google_sub, clean_name, avatar_url, now_iso, existing["id"]),
                )
                conn.commit()
                return self.get_user_by_id(existing["id"])  # type: ignore[return-value]

            user_id = f"usr_{uuid.uuid4().hex[:16]}"
            conn.execute(
                """
                INSERT INTO users (id, name, email, mobile, google_sub, avatar_url, auth_provider, created_at, last_login_at)
                VALUES (?, ?, ?, NULL, ?, ?, 'google', ?, ?)
                """,
                (user_id, clean_name, clean_email, google_sub, avatar_url, now_iso, now_iso),
            )
            conn.commit()
            return self.get_user_by_id(user_id)  # type: ignore[return-value]

    def create_otp_challenge(
        self,
        channel: str,
        identifier: str,
        purpose: str,
        code: str,
        name: Optional[str] = None,
        ttl_sec: int = 600,
    ) -> str:
        """Invalidate prior open challenges for the identifier and store a new hashed OTP."""
        now = int(time.time())
        challenge_id = f"otp_{uuid.uuid4().hex[:16]}"
        with self._connect() as conn:
            conn.execute(
                "UPDATE otp_challenges SET consumed = 1 WHERE channel = ? AND identifier = ? AND consumed = 0",
                (channel, identifier),
            )
            conn.execute(
                """
                INSERT INTO otp_challenges (id, channel, identifier, purpose, name, otp_hash, expires_at, attempts, consumed, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)
                """,
                (challenge_id, channel, identifier, purpose, (name or "").strip() or None, hash_otp(code), now + ttl_sec, now),
            )
            conn.commit()
        return challenge_id

    def verify_otp_and_login(
        self,
        channel: str,
        identifier: str,
        code: str,
        name: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Verify OTP code, mark consumed, and return or register the user."""
        now = int(time.time())
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT * FROM otp_challenges
                WHERE channel = ? AND identifier = ? AND consumed = 0
                ORDER BY created_at DESC LIMIT 1
                """,
                (channel, identifier),
            ).fetchone()
            if row is None:
                raise ValueError("No active OTP found. Please request a new OTP.")
            if now > int(row["expires_at"]):
                conn.execute("UPDATE otp_challenges SET consumed = 1 WHERE id = ?", (row["id"],))
                conn.commit()
                raise ValueError("This OTP has expired. Please request a new OTP.")
            if int(row["attempts"]) >= 5:
                conn.execute("UPDATE otp_challenges SET consumed = 1 WHERE id = ?", (row["id"],))
                conn.commit()
                raise ValueError("Too many wrong attempts. Please request a new OTP.")

            if not verify_otp_hash(code.strip(), row["otp_hash"]):
                conn.execute("UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = ?", (row["id"],))
                conn.commit()
                raise ValueError("Incorrect OTP. Please check and try again.")

            conn.execute("UPDATE otp_challenges SET consumed = 1 WHERE id = ?", (row["id"],))
            conn.commit()

            return self.upsert_otp_user(
                channel=channel,
                identifier=identifier,
                name=name or (row["name"] or ""),
            )

    def upsert_otp_user(self, channel: str, identifier: str, name: Optional[str] = None) -> Dict[str, Any]:
        """Create or update last_login_at for a verified OTP user."""
        now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
        col = "email" if channel == "email" else "mobile"
        with self._connect() as conn:
            existing = conn.execute(f"SELECT * FROM users WHERE {col} = ?", (identifier,)).fetchone()
            if existing:
                conn.execute("UPDATE users SET last_login_at = ? WHERE id = ?", (now_iso, existing["id"]))
                conn.commit()
                return self.get_user_by_id(existing["id"])  # type: ignore[return-value]

            display_name = (
                (name or "").strip()
                or (identifier.split("@")[0] if channel == "email" else f"Trader {identifier[-4:]}")
            )[:60]
            user_id = f"usr_{uuid.uuid4().hex[:16]}"
            provider = "gmail_otp" if channel == "email" else "mobile_otp"
            conn.execute(
                """
                INSERT INTO users (id, name, email, mobile, google_sub, avatar_url, auth_provider, created_at, last_login_at)
                VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?)
                """,
                (
                    user_id,
                    display_name,
                    identifier if channel == "email" else None,
                    identifier if channel == "mobile" else None,
                    provider,
                    now_iso,
                    now_iso,
                ),
            )
            conn.commit()
            return self.get_user_by_id(user_id)  # type: ignore[return-value]

    def ensure_user_from_claims(self, claims: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """Hydrate or reconstruct an authenticated user across stateless serverless containers."""
        sub = str(claims.get("sub") or "").strip()
        if not sub:
            return None
        existing = self.get_user_by_id(sub)
        if existing:
            return existing
        now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
        email = claims.get("email")
        mobile = claims.get("mobile")
        name = str(claims.get("name") or (str(email).split("@")[0] if email else "Niveshak Trader"))[:60]
        provider = str(claims.get("provider") or claims.get("auth_provider") or "gmail_otp")
        created_at = str(claims.get("created_at") or now_iso)
        last_login_at = str(claims.get("last_login_at") or now_iso)
        try:
            with self._connect() as conn:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO users (id, name, email, mobile, google_sub, avatar_url, auth_provider, created_at, last_login_at)
                    VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)
                    """,
                    (sub, name, email, mobile, claims.get("avatar_url"), provider, created_at, last_login_at),
                )
                conn.commit()
            return self.get_user_by_id(sub)
        except Exception:
            return {
                "id": sub,
                "name": name,
                "email": email,
                "mobile": mobile,
                "avatar_url": claims.get("avatar_url"),
                "auth_provider": provider,
                "created_at": created_at,
                "last_login_at": last_login_at,
            }
