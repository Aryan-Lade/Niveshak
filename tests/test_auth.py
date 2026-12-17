"""
Tests for Niveshak free lifetime authentication:
- Gmail / Email OTP registration, login, wrong-code rejection, and lockout
- Mobile OTP normalization (+91) and webhook/dev-mode delivery
- Google OAuth 2.0 start + callback + CSRF state check
- Session persistence (/api/v1/auth/me, /logout) and strict non-dev mode
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from stock_engine.api.main import app
from stock_engine.auth import providers as auth_providers


@pytest.fixture
def auth_client(tmp_path, monkeypatch):
    db_file = tmp_path / "auth_test.db"
    monkeypatch.setenv("AUTH_DB_PATH", str(db_file))
    monkeypatch.setenv("JWT_SECRET", "unit-test-jwt-secret-key")
    monkeypatch.setenv("AUTH_DEV_MODE", "true")
    monkeypatch.delenv("SMTP_USER", raising=False)
    monkeypatch.delenv("SMTP_PASS", raising=False)
    monkeypatch.delenv("SMS_WEBHOOK_URL", raising=False)
    monkeypatch.delenv("GOOGLE_CLIENT_ID", raising=False)
    monkeypatch.delenv("GOOGLE_CLIENT_SECRET", raising=False)
    return TestClient(app)


def test_providers_endpoint_defaults(auth_client):
    resp = auth_client.get("/api/v1/auth/providers")
    assert resp.status_code == 200
    body = resp.json()
    assert body["google_enabled"] is False
    assert body["gmail_smtp_enabled"] is False
    assert body["dev_mode"] is True


def test_email_otp_register_and_login_flow(auth_client):
    # Login before registration must fail with 404
    pre_login = auth_client.post(
        "/api/v1/auth/otp/request",
        json={"channel": "email", "identifier": "trader@gmail.com", "purpose": "login"},
    )
    assert pre_login.status_code == 404

    # Register via Gmail OTP
    reg_req = auth_client.post(
        "/api/v1/auth/otp/request",
        json={"channel": "email", "identifier": "Trader@Gmail.com", "purpose": "register", "name": "Aryan Lade"},
    )
    assert reg_req.status_code == 200
    data = reg_req.json()
    assert data["identifier"] == "trader@gmail.com"
    assert data["dev_mode"] is True and len(data["dev_otp"]) == 6

    # Wrong OTP fails
    bad = auth_client.post(
        "/api/v1/auth/otp/verify",
        json={"channel": "email", "identifier": "trader@gmail.com", "code": "000000"},
    )
    assert bad.status_code == 400

    # Correct OTP verifies and sets session cookie + Bearer token
    ok = auth_client.post(
        "/api/v1/auth/otp/verify",
        json={"channel": "email", "identifier": "trader@gmail.com", "code": data["dev_otp"]},
    )
    assert ok.status_code == 200
    session = ok.json()
    assert session["user"]["name"] == "Aryan Lade"
    assert session["user"]["email"] == "trader@gmail.com"
    assert session["user"]["auth_provider"] == "gmail_otp"

    # /me works with Bearer token and cookie
    me = auth_client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {session['access_token']}"})
    assert me.status_code == 200
    assert me.json()["email"] == "trader@gmail.com"

    # Subsequent login OTP succeeds for existing account
    login_req = auth_client.post(
        "/api/v1/auth/otp/request",
        json={"channel": "email", "identifier": "trader@gmail.com", "purpose": "login"},
    )
    assert login_req.status_code == 200

    # Logout clears cookie
    out = auth_client.post("/api/v1/auth/logout")
    assert out.status_code == 200
    assert auth_client.get("/api/v1/auth/me").status_code == 401


def test_mobile_otp_normalizes_indian_number(auth_client):
    req = auth_client.post(
        "/api/v1/auth/otp/request",
        json={"channel": "mobile", "identifier": "9876543210", "purpose": "register", "name": "Meera"},
    )
    assert req.status_code == 200
    body = req.json()
    assert body["identifier"] == "+919876543210"

    ver = auth_client.post(
        "/api/v1/auth/otp/verify",
        json={"channel": "mobile", "identifier": "9876543210", "code": body["dev_otp"]},
    )
    assert ver.status_code == 200
    assert ver.json()["user"]["mobile"] == "+919876543210"
    assert ver.json()["user"]["auth_provider"] == "mobile_otp"


def test_otp_lockout_after_five_wrong_attempts(auth_client):
    req = auth_client.post(
        "/api/v1/auth/otp/request",
        json={"channel": "email", "identifier": "lock@gmail.com", "purpose": "register"},
    )
    code = req.json()["dev_otp"]
    wrong = "999999" if code != "999999" else "111111"
    for _ in range(5):
        r = auth_client.post(
            "/api/v1/auth/otp/verify",
            json={"channel": "email", "identifier": "lock@gmail.com", "code": wrong},
        )
        assert r.status_code == 400
    locked = auth_client.post(
        "/api/v1/auth/otp/verify",
        json={"channel": "email", "identifier": "lock@gmail.com", "code": code},
    )
    assert locked.status_code == 400
    assert "Too many" in locked.json()["detail"]


def test_strict_mode_without_smtp_returns_503(auth_client, monkeypatch):
    monkeypatch.setenv("AUTH_DEV_MODE", "false")
    resp = auth_client.post(
        "/api/v1/auth/otp/request",
        json={"channel": "email", "identifier": "prod@gmail.com", "purpose": "register"},
    )
    assert resp.status_code == 503


def test_google_oauth_start_and_callback(auth_client, monkeypatch):
    # Unconfigured Google redirects cleanly back to #/auth?auth_error=google_not_configured
    unconf = auth_client.get("/api/v1/auth/google/start", follow_redirects=False)
    assert unconf.status_code == 302
    assert "google_not_configured" in unconf.headers["location"]

    # Configure Google OAuth and mock token exchange
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "test-google-client-id")
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "test-google-secret")
    monkeypatch.setattr(
        auth_providers,
        "exchange_google_code",
        lambda code, redirect_uri: {
            "sub": "google-sub-123",
            "email": "aryan.google@gmail.com",
            "name": "Aryan Google",
            "picture": "https://example.com/avatar.png",
        },
    )

    from urllib.parse import parse_qs, urlparse
    from stock_engine.api import main as api_main

    monkeypatch.setattr(api_main, "exchange_google_code", lambda code, redirect_uri: {
        "sub": "google-sub-123",
        "email": "aryan.google@gmail.com",
        "name": "Aryan Google",
        "picture": "https://example.com/avatar.png",
    })

    start = auth_client.get("/api/v1/auth/google/start", follow_redirects=False)
    assert start.status_code == 302
    auth_url = start.headers["location"]
    assert auth_url.startswith("https://accounts.google.com/o/oauth2/v2/auth")
    state = parse_qs(urlparse(auth_url).query)["state"][0]

    # Invalid state is rejected
    bad_cb = auth_client.get("/api/v1/auth/google/callback?code=abc&state=tampered", follow_redirects=False)
    assert bad_cb.status_code == 302
    assert "invalid_oauth_state" in bad_cb.headers["location"]

    # Valid state logs user in and sets cookie
    good_cb = auth_client.get(f"/api/v1/auth/google/callback?code=validcode&state={state}", follow_redirects=False)
    assert good_cb.status_code == 302
    assert good_cb.headers["location"] == "/niveshak#/home"

    me = auth_client.get("/api/v1/auth/me")
    assert me.status_code == 200
    assert me.json()["email"] == "aryan.google@gmail.com"
    assert me.json()["auth_provider"] == "google"


def test_instant_google_and_stateless_serverless_otp(auth_client, tmp_path, monkeypatch):
    # Instant Google sign-in works cleanly when Cloud OAuth credentials are not configured
    g = auth_client.post(
        "/api/v1/auth/google/instant",
        json={"email": "instant.user@gmail.com", "name": "Instant Trader"},
    )
    assert g.status_code == 200
    g_body = g.json()
    assert g_body["user"]["email"] == "instant.user@gmail.com"
    assert g_body["user"]["auth_provider"] == "google"
    token = g_body["access_token"]

    # Simulate hitting a fresh stateless serverless container (empty SQLite /tmp DB)
    cold_db = tmp_path / "cold_start_auth.db"
    monkeypatch.setenv("AUTH_DB_PATH", str(cold_db))
    me = auth_client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200
    assert me.json()["email"] == "instant.user@gmail.com"

    # Simulate OTP request on instance A and verify on cold instance B via signed challenge_token
    monkeypatch.setenv("AUTH_DB_PATH", str(tmp_path / "instance_a.db"))
    req = auth_client.post(
        "/api/v1/auth/otp/request",
        json={"channel": "email", "identifier": "vercel@gmail.com", "purpose": "register", "name": "Vercel User"},
    )
    assert req.status_code == 200
    req_data = req.json()
    assert req_data["challenge_token"]

    monkeypatch.setenv("AUTH_DB_PATH", str(tmp_path / "instance_b.db"))
    ver = auth_client.post(
        "/api/v1/auth/otp/verify",
        json={
            "channel": "email",
            "identifier": "vercel@gmail.com",
            "code": req_data["dev_otp"],
            "challenge_token": req_data["challenge_token"],
        },
    )
    assert ver.status_code == 200
    assert ver.json()["user"]["email"] == "vercel@gmail.com"
    assert ver.json()["user"]["name"] == "Vercel User"
