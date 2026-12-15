"""
Real NSE market feed adapter for the Niveshak terminal.

Fetches real equity OHLCV bars (5-minute intraday + 3-month daily) from Yahoo
Finance across the 207-stock NSE F&O universe, maps them onto the terminal's
09:30-15:30 IST SessionData grid, and caches responses with a short TTL while
the market is open and a longer TTL after market close so the website stays
fast and responsive 24/7.

Note on Open Interest (OI):
Yahoo Finance provides real NSE cash-market OHLCV prices and volumes, but does
not expose NSE derivatives Open Interest. When running on the Yahoo Finance
feed, ``oi_pct`` is computed as a transparent volume-weighted flow accumulation
proxy and flagged via ``meta.oi_source == "volume_flow_proxy"``.
"""

from __future__ import annotations

import datetime as dt
import logging
import os
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd
try:
    import yfinance as yf
except ImportError:  # pragma: no cover - fallback when yfinance is omitted
    yf = None  # type: ignore[assignment]

from stock_engine.analytics.market_engine import (
    BAR_MINUTES,
    BARS_PER_SESSION,
    IST,
    SESSION_MINUTES,
    SESSION_OPEN,
    MarketEngine,
    SessionData,
    resolve_session,
    simulate_day,
    tick_round,
)
from stock_engine.analytics.universe import UNIVERSE

logger = logging.getLogger(__name__)

# NSE ticker renames on Yahoo Finance
YF_ALIASES: Dict[str, str] = {
    "LTIM": "LTM",
}

OPEN_CACHE_TTL_SEC = 60.0
CLOSED_CACHE_TTL_SEC = 900.0

_CACHE_LOCK = threading.Lock()
_FRAME_CACHE: Dict[str, Any] = {
    "fetched_at": 0.0,
    "daily_df": None,
    "intra_df": None,
}
_SESSION_CACHE: Dict[Tuple[str, float], SessionData] = {}


def yf_symbol(symbol: str) -> str:
    """Map an NSE universe symbol to its Yahoo Finance ticker."""
    return f"{YF_ALIASES.get(symbol, symbol)}.NS"


def _download_yfinance_frames() -> Tuple[pd.DataFrame, pd.DataFrame]:
    """Download 3-month daily and 5-day 5-minute bars for the full universe."""
    if yf is None:
        return pd.DataFrame(), pd.DataFrame()
    tickers = [yf_symbol(inst.symbol) for inst in UNIVERSE]
    daily_df = yf.download(
        tickers,
        period="3mo",
        interval="1d",
        progress=False,
        group_by="ticker",
        threads=True,
        auto_adjust=False,
    )
    intra_df = yf.download(
        tickers,
        period="5d",
        interval="5m",
        progress=False,
        group_by="ticker",
        threads=True,
        auto_adjust=False,
    )
    return daily_df, intra_df


def _extract_ticker_df(df: Optional[pd.DataFrame], ticker: str) -> pd.DataFrame:
    """Safely extract one ticker's OHLCV DataFrame from a yf.download batch."""
    if df is None or df.empty:
        return pd.DataFrame()
    if isinstance(df.columns, pd.MultiIndex):
        level0 = df.columns.get_level_values(0)
        if ticker not in level0:
            return pd.DataFrame()
        sub = df[ticker].copy()
    else:
        sub = df.copy()
    cols = [c for c in ("Open", "High", "Low", "Close", "Volume") if c in sub.columns]
    if len(cols) < 4:
        return pd.DataFrame()
    return sub[cols].dropna(subset=["Close"])


def _detect_actual_session_date(
    requested_date: dt.date,
    daily_df: pd.DataFrame,
    intra_df: pd.DataFrame,
) -> dt.date:
    """Pick the latest NSE trading date available in the downloaded feed."""
    candidate_dates: List[dt.date] = []
    if intra_df is not None and not intra_df.empty:
        idx = pd.to_datetime(intra_df.index)
        if idx.tz is None:
            idx = idx.tz_localize("UTC")
        idx_ist = idx.tz_convert(IST)
        candidate_dates = sorted({ts.date() for ts in idx_ist})
    elif daily_df is not None and not daily_df.empty:
        candidate_dates = sorted({pd.Timestamp(ts).date() for ts in daily_df.index})

    if not candidate_dates:
        raise RuntimeError("No live market timestamps available from Yahoo Finance")

    eligible = [d for d in candidate_dates if d <= requested_date]
    return eligible[-1] if eligible else candidate_dates[-1]


def _intraday_profile() -> np.ndarray:
    """Typical U-shaped intraday NSE volume distribution over 360 minutes."""
    minutes = np.arange(SESSION_MINUTES)
    profile = 1.0 + 1.8 * np.exp(-minutes / 22.0) + 1.3 * np.exp(-(SESSION_MINUTES - 1 - minutes) / 28.0)
    return profile / profile.mean()


def build_session_from_frames(
    requested_date: dt.date,
    daily_df: pd.DataFrame,
    intra_df: pd.DataFrame,
) -> SessionData:
    """Convert raw daily and 5-minute DataFrames into a MarketEngine SessionData."""
    actual_date = _detect_actual_session_date(requested_date, daily_df, intra_df)
    n = len(UNIVERSE)
    t_count = SESSION_MINUTES
    profile = _intraday_profile()
    cum_profile = np.cumsum(profile)

    prev_close = np.zeros(n, dtype=float)
    prev_high = np.zeros(n, dtype=float)
    prev_low = np.zeros(n, dtype=float)
    daily_range_pct = np.zeros(n, dtype=float)
    avg_turnover_cr = np.zeros(n, dtype=float)
    open_pct = np.zeros(n, dtype=float)
    pct = np.zeros((n, t_count), dtype=float)
    oi_pct = np.zeros((n, t_count), dtype=float)
    minute_rel_volume = np.zeros((n, t_count), dtype=float)
    volume_ratio = np.ones((n, t_count), dtype=float)
    wick_up_pct = np.zeros((n, BARS_PER_SESSION), dtype=float)
    wick_down_pct = np.zeros((n, BARS_PER_SESSION), dtype=float)
    daily_histories: List[List[Dict[str, Any]]] = []

    open_total_min = SESSION_OPEN.hour * 60 + SESSION_OPEN.minute

    for i, inst in enumerate(UNIVERSE):
        ticker = yf_symbol(inst.symbol)
        d_sub = _extract_ticker_df(daily_df, ticker)
        i_sub = _extract_ticker_df(intra_df, ticker)

        # --- Daily history & previous-session pivots ----------------------
        hist_bars: List[Dict[str, Any]] = []
        today_daily_row: Optional[pd.Series] = None
        if not d_sub.empty:
            d_dates = [pd.Timestamp(ts).date() for ts in d_sub.index]
            d_sub = d_sub.copy()
            d_sub["_date"] = d_dates
            past = d_sub[d_sub["_date"] < actual_date].tail(60)
            today_rows = d_sub[d_sub["_date"] == actual_date]
            if not today_rows.empty:
                today_daily_row = today_rows.iloc[-1]

            if not past.empty:
                last_row = past.iloc[-1]
                pc = float(last_row["Close"])
                ph = float(last_row["High"])
                pl = float(last_row["Low"])
                recent = past.tail(20)
                ranges = ((recent["High"] - recent["Low"]) / np.maximum(recent["Close"], 1e-6)) * 100.0
                dr = float(np.clip(ranges.mean(), 0.5, 8.0))
                turnovers = (recent["Close"] * recent.get("Volume", 0)) / 1e7
                pos_turn = turnovers[turnovers > 0]
                avg_t = float(max(10.0, pos_turn.mean())) if not pos_turn.empty else 150.0

                for _, r in past.iterrows():
                    c_v = float(r["Close"])
                    o_v = c_v if pd.isna(r.get("Open")) else float(r["Open"])
                    h_v = max(o_v, c_v) if pd.isna(r.get("High")) else float(r["High"])
                    l_v = min(o_v, c_v) if pd.isna(r.get("Low")) else float(r["Low"])
                    raw_vol = r.get("Volume", 0)
                    v_v = 0 if pd.isna(raw_vol) else int(max(0, float(raw_vol)))
                    hist_bars.append({
                        "time": r["_date"].isoformat(),
                        "open": tick_round(o_v),
                        "high": tick_round(max(h_v, o_v, c_v)),
                        "low": tick_round(min(l_v, o_v, c_v)),
                        "close": tick_round(c_v),
                        "volume": v_v,
                    })
            else:
                pc = float(inst.ref_price)
                ph = pc * 1.01
                pl = pc * 0.99
                dr = 1.8
                avg_t = 150.0
        else:
            pc = float(inst.ref_price)
            ph = pc * 1.01
            pl = pc * 0.99
            dr = 1.8
            avg_t = 150.0

        prev_close[i] = max(pc, 0.05)
        prev_high[i] = max(ph, prev_close[i])
        prev_low[i] = min(pl, prev_close[i])
        daily_range_pct[i] = dr
        avg_turnover_cr[i] = avg_t
        daily_histories.append(hist_bars)

        avg_minute_shares = max(1.0, (avg_t * 1e7) / prev_close[i] / t_count)

        # --- Intraday 5m bars aligned to 09:30-15:30 IST ------------------
        bar_map: Dict[int, Tuple[float, float, float, float, float]] = {}
        pre_open_ref: Optional[float] = None
        if not i_sub.empty:
            idx = pd.to_datetime(i_sub.index)
            if idx.tz is None:
                idx = idx.tz_localize("UTC")
            idx_ist = idx.tz_convert(IST)
            i_sub = i_sub.copy()
            i_sub["_ist"] = idx_ist
            day_bars = i_sub[i_sub["_ist"].dt.date == actual_date]
            for _, r in day_bars.iterrows():
                ts = r["_ist"]
                bar_min = ts.hour * 60 + ts.minute - open_total_min
                c_v = float(r["Close"])
                o_v = c_v if pd.isna(r.get("Open")) else float(r["Open"])
                h_v = max(o_v, c_v) if pd.isna(r.get("High")) else float(r["High"])
                l_v = min(o_v, c_v) if pd.isna(r.get("Low")) else float(r["Low"])
                raw_vol = r.get("Volume", 0.0)
                v_v = 0.0 if pd.isna(raw_vol) else float(max(0.0, raw_vol))
                if bar_min < 0:
                    pre_open_ref = c_v
                elif 0 <= bar_min < t_count:
                    slot = bar_min // BAR_MINUTES
                    bar_map[slot] = (o_v, h_v, l_v, c_v, v_v)

        if bar_map:
            first_slot = min(bar_map)
            first_open = bar_map[first_slot][0]
            open_price = pre_open_ref if pre_open_ref is not None and first_slot > 0 else first_open
            open_pct[i] = (open_price / prev_close[i] - 1.0) * 100.0
            last_price = open_price

            for k in range(BARS_PER_SESSION):
                lo, hi = k * BAR_MINUTES, (k + 1) * BAR_MINUTES
                if k in bar_map:
                    b_open, b_high, b_low, b_close, b_vol = bar_map[k]
                else:
                    b_open = last_price
                    b_high = last_price
                    b_low = last_price
                    b_close = last_price
                    b_vol = 0.0

                # Interpolate minute closes inside the 5-minute bar so segment[-1] == b_close
                seg_prices = np.linspace(b_open, b_close, BAR_MINUTES + 1)[1:]
                pct[i, lo:hi] = (seg_prices / prev_close[i] - 1.0) * 100.0

                ref_start = open_price if k == 0 else last_price
                body_high = max(ref_start, float(seg_prices.max()))
                body_low = min(ref_start, float(seg_prices.min()))
                wick_up_pct[i, k] = max(0.0, (b_high / max(body_high, 1e-6) - 1.0) * 100.0)
                wick_down_pct[i, k] = max(0.0, (1.0 - b_low / max(body_low, 1e-6)) * 100.0)

                minute_rel_volume[i, lo:hi] = (b_vol / BAR_MINUTES) / avg_minute_shares
                last_price = b_close

        elif today_daily_row is not None:
            d_open = float(today_daily_row["Open"])
            d_close = float(today_daily_row["Close"])
            d_vol = float(max(0.0, today_daily_row.get("Volume", 0.0) or 0.0))
            open_pct[i] = (d_open / prev_close[i] - 1.0) * 100.0
            path = np.linspace(d_open, d_close, t_count)
            pct[i, :] = (path / prev_close[i] - 1.0) * 100.0
            minute_rel_volume[i, :] = (d_vol / t_count) / avg_minute_shares
        else:
            open_pct[i] = 0.0
            pct[i, :] = 0.0
            minute_rel_volume[i, :] = 1.0

        cum_rel = np.cumsum(minute_rel_volume[i, :])
        vr = np.where(cum_rel > 0, cum_rel / cum_profile, 1.0)
        volume_ratio[i, :] = np.clip(vr, 0.05, 10.0)

        # Transparent volume-weighted flow accumulation proxy for OI%
        delta_pct = np.diff(np.concatenate([[open_pct[i]], pct[i, :]]))
        flow = delta_pct * np.clip(minute_rel_volume[i, :], 0.25, 4.0)
        oi_pct[i, :] = np.clip(np.cumsum(flow) * 1.4, -15.0, 15.0)

    return SessionData(
        session_date=requested_date,
        prev_close=prev_close,
        prev_high=prev_high,
        prev_low=prev_low,
        daily_range_pct=daily_range_pct,
        avg_turnover_cr=avg_turnover_cr,
        open_pct=open_pct,
        pct=pct,
        oi_pct=oi_pct,
        minute_rel_volume=minute_rel_volume,
        volume_ratio=volume_ratio,
        wick_up_pct=wick_up_pct,
        wick_down_pct=wick_down_pct,
        daily_history=tuple(daily_histories),
        actual_session_date=actual_date,
        oi_source="volume_flow_proxy",
    )


def fetch_live_session(
    session_date: dt.date,
    clock: Optional[Callable[[], dt.datetime]] = None,
) -> SessionData:
    """Return cached or freshly downloaded live SessionData for ``session_date``."""
    now = (clock or (lambda: dt.datetime.now(tz=IST)))()
    state = resolve_session(now).state
    ttl = OPEN_CACHE_TTL_SEC if state == "open" else CLOSED_CACHE_TTL_SEC

    with _CACHE_LOCK:
        now_mono = time.monotonic()
        stale = (
            _FRAME_CACHE["daily_df"] is None
            or _FRAME_CACHE["intra_df"] is None
            or (now_mono - _FRAME_CACHE["fetched_at"]) > ttl
        )
        if stale:
            daily_df, intra_df = _download_yfinance_frames()
            _FRAME_CACHE["daily_df"] = daily_df
            _FRAME_CACHE["intra_df"] = intra_df
            _FRAME_CACHE["fetched_at"] = now_mono
            _SESSION_CACHE.clear()

        cache_key = (session_date.isoformat(), _FRAME_CACHE["fetched_at"])
        if cache_key not in _SESSION_CACHE:
            _SESSION_CACHE[cache_key] = build_session_from_frames(
                requested_date=session_date,
                daily_df=_FRAME_CACHE["daily_df"],
                intra_df=_FRAME_CACHE["intra_df"],
            )
        return _SESSION_CACHE[cache_key]


def clear_live_cache() -> None:
    """Reset the in-memory live feed cache (useful for tests)."""
    with _CACHE_LOCK:
        _FRAME_CACHE["fetched_at"] = 0.0
        _FRAME_CACHE["daily_df"] = None
        _FRAME_CACHE["intra_df"] = None
        _SESSION_CACHE.clear()


def get_live_market_engine(clock: Optional[Callable[[], dt.datetime]] = None) -> MarketEngine:
    """
    Build a MarketEngine backed by the real Yahoo Finance NSE feed.
    Falls back cleanly to the simulated session only if NIVESHAK_DATA_MODE=simulated
    or if the upstream feed fails.
    """
    mode = os.getenv("NIVESHAK_DATA_MODE", "live").strip().lower()
    if mode == "simulated":
        return MarketEngine(clock=clock, feed=simulate_day, data_mode="simulated")

    clock_fn = clock or (lambda: dt.datetime.now(tz=IST))
    session = resolve_session(clock_fn())
    try:
        day = fetch_live_session(session.session_date, clock=clock_fn)
        return MarketEngine(clock=clock_fn, feed=lambda _d: day, data_mode="live")
    except Exception as exc:
        logger.warning("Live NSE feed unavailable, falling back to simulated session: %s", exc)
        return MarketEngine(clock=clock_fn, feed=simulate_day, data_mode="simulated")
