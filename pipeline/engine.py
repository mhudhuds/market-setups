"""Opening-range plan + Time Machine on any session definition, using the Day Trader pack's own
simulation code (timemachine.build_pool, simulate, history_replay, verdict) unchanged.

The pack's tool is written for New York sessions (9:30-16:00, 78 five-minute bars). Coins trade
around the clock, so for them a "session" here is one UTC day (00:00-24:00, 288 bars) and the opening
range is its first 15 minutes. Everything else is the pack's rule: entry = first completed bar after
the range to CLOSE above its high, stop = range midpoint rounded down to the cent, target = 1R,
10,000 replays (seed 19) drawn from the asset's own bars at that time of day over the past sessions,
plus the same rule replayed on every past full session.

test_engine.py checks that this module, set to New York sessions, reproduces the pack's TSLA numbers.
"""
import datetime
import importlib.util
import math
import os

EPOCH = datetime.datetime(1970, 1, 1)


def load_tm(pack):
    spec = importlib.util.spec_from_file_location("pack_timemachine", os.path.join(pack, "trader-timemachine", "timemachine.py"))
    tm = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(tm)
    return tm


class Session:
    """How bars group into sessions. `local(utc)` -> naive local time; open_min; n bars."""

    def __init__(self, kind, tm):
        self.kind = kind
        if kind == "ny":
            self.local, self.open_min, self.n = tm.to_eastern, tm.OPEN_MIN, tm.SESSION_BARS
        elif kind == "utc":
            self.local, self.open_min, self.n = (lambda u: u), 0, 288
        else:
            raise ValueError(kind)

    def label(self, slot):
        m = self.open_min + 5 * slot
        return "%02d:%02d" % (m // 60 % 24, m % 60)


def parse(result, sess, now_utc):
    """Yahoo v8 chart result -> {date: {slot: bar}} of completed bars inside the session."""
    stamps = result.get("timestamp") or []
    q = ((result.get("indicators") or {}).get("quote") or [{}])[0] or {}
    cols = [q.get(k) or [] for k in ("open", "high", "low", "close", "volume")]
    days = {}
    for i, ts in enumerate(stamps):
        o, h, l, c, v = [col[i] if i < len(col) else None for col in cols]
        if ts is None or None in (o, h, l, c) or int(ts) % 300:
            continue
        start = EPOCH + datetime.timedelta(seconds=int(ts))
        if start + datetime.timedelta(minutes=5) > now_utc:
            continue
        loc = sess.local(start)
        mins = loc.hour * 60 + loc.minute - sess.open_min
        if mins < 0 or mins >= sess.n * 5:
            continue
        days.setdefault(loc.date().isoformat(), {})[mins // 5] = {
            "date": loc.date().isoformat(), "slot": mins // 5, "start": loc.strftime("%H:%M"),
            "o": o, "h": h, "l": l, "c": c, "v": v or 0}
    return days


def run(tm, sess, result, now_utc, or_minutes=15, target_r=1.0, replays=10000, seed=19, window=2, day=None):
    """Today's plan and odds. Returns a dict with status: forming | waiting | triggered | no_data."""
    saved = (tm.SESSION_BARS, tm.OPEN_MIN)
    tm.SESSION_BARS, tm.OPEN_MIN = sess.n, sess.open_min  # the pack's engine reads these module constants
    try:
        days = parse(result, sess, now_utc)
        if not days:
            return {"status": "no_data"}
        today = day or max(days)
        D = days.get(today, {})
        n = or_minutes // 5
        last = sess.n - 1
        full = [(d, [days[d][i] for i in range(sess.n)]) for d in sorted(days) if d < today and len(days[d]) == sess.n]
        out = {"day": today, "session": sess.kind, "bars_today": len(D), "pool_sessions": len(full),
               "bars": [{"slot": i, "time": D[i]["start"], "open": D[i]["o"], "high": D[i]["h"], "low": D[i]["l"],
                         "close": D[i]["c"], "volume": D[i]["v"]} for i in sorted(D)]}
        if not all(i in D for i in range(n)):
            out["status"] = "forming"
            return out
        oh, ol = tm.opening_range(D, n)
        out["or_high"], out["or_low"] = round(oh, 6), round(ol, 6)
        k = next((i for i in range(n, last + 1) if i in D and D[i]["c"] > oh), None)
        if k is None:
            out["status"] = "waiting"
            out["last_close"] = D[max(D)]["c"]
            return out
        entry = round(D[k]["c"], 2 if D[k]["c"] >= 1 else 6)
        rule = {"setup": "orb", "or_minutes": or_minutes, "stop_rule": "or_mid", "target_r": target_r}
        stop = tm.rule_stop(rule, oh, ol, entry, True) if entry >= 1 else math.floor((oh + ol) / 2 * 1e6) / 1e6
        if stop >= entry:
            out["status"] = "too_tight"
            return out
        target = round(entry + target_r * (entry - stop), 2 if entry >= 1 else 6)
        out.update({"status": "triggered", "entry_slot": k, "entry_time": sess.label(k + 1), "entry": entry,
                    "stop": stop, "target": target, "risk_per_share": round(entry - stop, 6)})
        if len(full) < tm.MIN_SESSIONS:
            out["mc_error"] = "only %d full past sessions (need %d)" % (len(full), tm.MIN_SESSIONS)
            return out
        pool = tm.build_pool(full)
        mc = tm.simulate(pool, entry, stop, target, k, last, replays=replays, seed=seed, window=window)
        mc.pop("sample_paths", None)
        mc["band_times"] = [sess.label(i) for i in range(k, last + 1)]
        hist = tm.history_replay(full, rule, last)
        for t in hist["trades"]:
            t["time"] = None  # the pack labels New York clock times; recomputed below
        for t, (d, Dd) in zip(hist["trades"], [x for x in full if _triggered(tm, x[1], n, last)]):
            kk = next(i for i in range(n, last + 1) if Dd[i]["c"] > tm.opening_range(Dd, n)[0])
            t["time"] = sess.label(kk + 1)
        out["mc"] = mc
        out["history"] = hist
        out["verdict"] = tm.verdict(dict(mc, until=sess.label(last + 1)))
        return out
    finally:
        tm.SESSION_BARS, tm.OPEN_MIN = saved


def _triggered(tm, D, n, last):
    oh, ol = tm.opening_range(D, n)
    kk = next((i for i in range(n, last + 1) if D[i]["c"] > oh), None)
    if kk is None:
        return False
    e = round(D[kk]["c"], 2)
    s = tm.rule_stop({"stop_rule": "or_mid"}, oh, ol, e, True)
    return e - s > 0
