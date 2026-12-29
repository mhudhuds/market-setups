"""Trade journal and scorecard for the published plans.

Each run:
  1. SETTLE every pending journal row whose session has ended: rebuild that session's plan with the
     same engine (so levels match what was published), then walk the bars: stop first, then target,
     bar by bar (a bar touching both counts as stop); otherwise out at the session's last close.
     This is the pack's own history_replay rule. It reuses the chart this run's refresh saved
     (<work>/charts) when that chart was fetched after the session ended; otherwise it fetches.
  2. LOG (10:20 ET opening-range runs only) one row per covered asset for its session, the first
     time that session is published. Stocks are logged only when published during their New York
     session, coins only on their own UTC day.
  3. Write scorecard.json for the site.

Two tallies:
  rule        every trigger of the rule in a logged session (tests the method).
  actionable  only plans published as triggered and still open (target and stop untouched), with
              the session still running. Entry is the last close the page showed, which a reader
              could actually have got; stop and target are as published.

R is net of costs: cost_pct per side (config "journal") on entry and exit, divided by the risk per
unit. Cost filter: a trade whose round-trip cost (2 x cost x entry) is more than max_cost_share_pct of
its risk is "blocked": its outcome is still recorded, but it is left out of both tallies. The filter is
re-applied to every row on each run, so changing the limit re-scores the whole journal. Dollars are R x (budget x risk_pct), the site's default sizing, not compounded.
"""
import argparse
import csv
import datetime
import json
import math
import os
import statistics
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import engine  # noqa: E402

FIELDS = ["day", "symbol", "class", "why", "session", "published_utc", "pub_status", "pub_open",
          "p_target", "p_stop", "pub_entry", "pub_stop", "pub_target", "act_slot", "act_fill",
          "status", "entry_time", "entry", "stop", "target", "outcome", "exit", "exit_time",
          "r_gross", "r_net", "act_outcome", "act_exit", "act_r_gross", "act_r_net", "settled_utc", "note",
          "cost_share", "act_cost_share"]


def fnum(v):
    return None if v in (None, "") else float(v)


def session_over(row, now_utc, tm):
    day = datetime.date.fromisoformat(row["day"])
    if row["session"] == "utc":
        return now_utc.date() > day
    et = tm.to_eastern(now_utc)
    return et.date() > day or (et.date() == day and et.hour >= 16)


def bar_end(t):
    h, m = map(int, t.split(":"))
    m += 5
    return "%02d:%02d" % (h + m // 60, m % 60) if h + m // 60 < 24 else "24:00"


def walk(bars, after_slot, entry, stop, target, last_slot):
    """Stop first, then target, bar by bar after `after_slot`; else the close of the last bar.
    Times are bar END times, like the entry time the site shows."""
    for b in bars:
        if b["slot"] <= after_slot:
            continue
        if b["low"] <= stop:
            return "stop", stop, bar_end(b["time"])
        if b["high"] >= target:
            return "target", target, bar_end(b["time"])
    lastb = max(bars, key=lambda b: b["slot"])
    return "close", lastb["close"], bar_end(lastb["time"]) + ("" if lastb["slot"] == last_slot else "*")


def r_of(entry, stop, exit_, cost):
    risk = entry - stop
    gross = (exit_ - entry) / risk
    return round(gross, 4), round(gross - cost * (entry + exit_) / risk, 4)


def cached_chart(cdir, row, tm):
    """The chart a refresh saved, if it was fetched after the row's session ended. Else None."""
    if not cdir:
        return None
    path = os.path.join(cdir, row["symbol"].replace("/", "_") + ".json")
    try:
        doc = json.load(open(path))
        fu = datetime.datetime.strptime(doc["fetched_utc"][:16], "%Y-%m-%dT%H:%M")
    except (OSError, ValueError, KeyError):
        return None
    return doc.get("result") if session_over(row, fu, tm) else None


def settle(rows, tm, cfg, now_utc, work=None):
    sessions = {"ny": engine.Session("ny", tm), "utc": engine.Session("utc", tm)}
    cdir = os.path.join(work, "charts") if work else None
    cache = {}
    for row in rows:
        if row["status"] != "pending" or not session_over(row, now_utc, tm):
            continue
        age = (now_utc.date() - datetime.date.fromisoformat(row["day"])).days
        sess = sessions[row["session"]]
        cost = cfg["cost_pct_crypto" if row["session"] == "utc" else "cost_pct_stock"] / 100
        try:
            res = cached_chart(cdir, row, tm)
            if res is None:
                if row["symbol"] not in cache:
                    cache[row["symbol"]] = tm.chart_result(tm.fetch_chart(row["symbol"]), row["symbol"])
                    time.sleep(tm.PAUSE)
                res = cache[row["symbol"]]
            o = engine.run(tm, sess, res, now_utc, replays=1, day=row["day"])
        except Exception as e:  # keep it pending; retry next run
            row["note"] = ("fetch failed: %s" % e)[:120]
            if age > 6:
                row["status"] = "void"
            continue
        bars = o.get("bars") or []
        last_slot = sess.n - 1
        # A finished session can end early (half-days such as 24 Dec): settle at its last bar, marked *.
        # Only wait when bars are missing and the session ended less than a day ago (data may lag).
        if not bars or (max(b["slot"] for b in bars) < last_slot - 2 and age < 1):
            row["note"] = "session bars incomplete"
            if age > 6:
                row["status"] = "void"
            continue
        row["settled_utc"] = now_utc.strftime("%Y-%m-%dT%H:%MZ")
        if o["status"] != "triggered":
            row["status"], row["outcome"] = "no_trade", o["status"]
            if row["pub_open"] == "1":
                row["note"] = "published open, but the rebuild did not trigger; not counted as actionable"
        else:
            row["status"] = "settled"
            oc, ex, at = walk(bars, o["entry_slot"], o["entry"], o["stop"], o["target"], last_slot)
            g, n = r_of(o["entry"], o["stop"], ex, cost)
            row.update({"entry_time": o["entry_time"], "entry": o["entry"], "stop": o["stop"],
                        "target": o["target"], "outcome": oc, "exit": ex, "exit_time": at, "r_gross": g, "r_net": n})
            if at.endswith("*"):
                row["note"] = "session ended early or last bars missing; out at the last bar"
        if row["pub_open"] == "1":
            fill, stop, target = fnum(row["act_fill"]), fnum(row["pub_stop"]), fnum(row["pub_target"])
            if fill is not None and stop < fill < target:
                oc, ex, _ = walk(bars, int(row["act_slot"]), fill, stop, target, last_slot)
                g, n = r_of(fill, stop, ex, cost)
                row.update({"act_outcome": oc, "act_exit": ex, "act_r_gross": g, "act_r_net": n})
            else:
                row["pub_open"] = "0"


def cost_share(entry, stop, cost):
    entry, stop = fnum(entry), fnum(stop)
    return None if entry is None or stop is None or entry <= stop else 2 * cost * entry / (entry - stop)


def apply_cost_filter(rows, cfg):
    """settled <-> blocked by the current limit; actionable rows get act_cost_share checked too."""
    lim = cfg.get("max_cost_share_pct", 100) / 100
    for r in rows:
        if r["status"] not in ("settled", "blocked"):
            continue
        cost = cfg["cost_pct_crypto" if r["session"] == "utc" else "cost_pct_stock"] / 100
        cs = cost_share(r["entry"], r["stop"], cost)
        r["cost_share"] = round(cs, 4) if cs is not None else None
        r["status"] = "blocked" if cs is not None and cs > lim else "settled"
        if r.get("act_r_net") not in (None, ""):
            acs = cost_share(r["act_fill"], r["pub_stop"], cost)
            r["act_cost_share"] = round(acs, 4) if acs is not None else None


def act_ok(r, lim):
    return r.get("act_r_net") not in (None, "") and (fnum(r.get("act_cost_share")) or 0) <= lim


def log(rows, data, tm, now_utc):
    summ = json.load(open(os.path.join(data, "summary.json")))
    if summ.get("mode") != "orb":
        return 0
    have = {(r["day"], r["symbol"]) for r in rows}
    et = tm.to_eastern(now_utc)
    added = 0
    for c in json.load(open(os.path.join(data, "covered.json"))):
        if c["status"] == "error" or not c.get("day"):
            continue
        coin = c["class"] == "Crypto"
        live = (now_utc.date().isoformat() == c["day"]) if coin else \
            (et.date().isoformat() == c["day"] and (et.hour, et.minute) < (16, 0))
        if not live or (c["day"], c["symbol"]) in have:
            continue
        doc = json.load(open(os.path.join(data, "asset", c["symbol"].replace("/", "_") + ".json")))
        bars = doc.get("bars") or []
        sf = c.get("so_far") or {}
        is_open = c["status"] == "triggered" and not sf.get("hit") and bars
        rows.append({
            "day": c["day"], "symbol": c["symbol"], "class": c["class"], "why": c["why"],
            "session": "utc" if coin else "ny", "published_utc": now_utc.strftime("%Y-%m-%dT%H:%MZ"),
            "pub_status": c["status"], "pub_open": "1" if is_open else "0",
            "p_target": c.get("p_target"), "p_stop": c.get("p_stop"),
            "pub_entry": c.get("entry"), "pub_stop": c.get("stop"), "pub_target": c.get("target"),
            "act_slot": bars[-1]["slot"] if is_open else None, "act_fill": bars[-1]["close"] if is_open else None,
            "status": "pending"})
        added += 1
    return added


# ---------------------------------------------------------------- scorecard
def cal_hit(r):
    """A plan counts as a hit if it hit the target, or closed the session at or above it."""
    if r["outcome"] == "target":
        return True
    if r["outcome"] == "close":
        e, t = fnum(r.get("exit")), fnum(r.get("target"))
        return e is not None and t is not None and e >= t
    return False


def stats(trades, key, per_r):
    """trades: settled rows with a value under key ('r_net' or 'act_r_net')."""
    rs = [fnum(t[key]) for t in trades]
    if not rs:
        return {"n": 0}
    oc = key.replace("r_net", "outcome") if key != "r_net" else "outcome"
    daily = {}
    for t, r in zip(trades, rs):
        daily[t["day"]] = daily.get(t["day"], 0) + r
    days = sorted(daily)
    eq, peak, dd, curve = 0.0, 0.0, 0.0, []
    for d in days:
        eq += daily[d]
        peak = max(peak, eq)
        dd = min(dd, eq - peak)
        curve.append({"day": d, "r": round(eq, 3)})
    dv = [daily[d] for d in days]
    sharpe = (statistics.mean(dv) / statistics.stdev(dv) * math.sqrt(252)) if len(dv) >= 5 and statistics.stdev(dv) > 0 else None
    wins, losses = [r for r in rs if r > 0], [r for r in rs if r <= 0]
    gkey = key.replace("net", "gross")
    return {
        "n": len(rs), "days": len(days),
        "target": sum(1 for t in trades if t[oc] == "target"), "stop": sum(1 for t in trades if t[oc] == "stop"),
        "close": sum(1 for t in trades if t[oc] == "close"),
        "win_rate": round(len(wins) / len(rs), 4), "avg_r": round(statistics.mean(rs), 4),
        "total_r": round(sum(rs), 3), "total_r_gross": round(sum(fnum(t[gkey]) for t in trades), 3),
        "profit_factor": round(sum(wins) / -sum(losses), 3) if losses and sum(losses) < 0 else None,
        "max_dd_r": round(dd, 3), "sharpe": round(sharpe, 2) if sharpe is not None else None,
        "dollars": round(sum(rs) * per_r, 2), "max_dd_dollars": round(dd * per_r, 2), "equity": curve}


def group(trades, field, key, per_r):
    out = []
    for g in sorted({t[field] for t in trades}):
        s = stats([t for t in trades if t[field] == g], key, per_r)
        s.pop("equity", None)
        out.append(dict(s, group=g))
    return out


def scorecard(rows, cfg_all, tm):
    acct = cfg_all["account"]
    per_r = acct["budget"] * acct["risk_pct"] / 100
    lim = cfg_all["journal"].get("max_cost_share_pct", 100) / 100
    settled = sorted([r for r in rows if r["status"] == "settled"], key=lambda r: (r["day"], r["symbol"]))
    act = [r for r in settled if act_ok(r, lim)]
    blocked = [r for r in rows if r["status"] == "blocked"]
    # publish timing: GitHub can start scheduled runs late, so say how many sessions went out late
    pubs = {}
    for r in rows:
        et = tm.to_eastern(datetime.datetime.strptime(r["published_utc"][:16], "%Y-%m-%dT%H:%M"))
        r["published_et"] = et.strftime("%m-%d %H:%M")
        if r["session"] == "ny":
            pubs[r["day"]] = (et.date().isoformat() == r["day"] and (et.hour, et.minute) <= (10, 45))
    calib = []
    pred = [r for r in settled if r["pub_status"] == "triggered" and r.get("p_target") not in (None, "")]
    for lo, hi in ((0, .2), (.2, .3), (.3, .4), (.4, .5), (.5, .6), (.6, 1.01)):
        xs = [r for r in pred if lo <= fnum(r["p_target"]) < hi]
        if xs:
            calib.append({"bin": "%d–%d%%" % (lo * 100, min(hi, 1) * 100), "n": len(xs),
                          "predicted": round(statistics.mean(fnum(r["p_target"]) for r in xs), 4),
                          "actual": round(sum(1 for r in xs if cal_hit(r)) / len(xs), 4)})
    by_sym = {}
    for r in settled:
        s = by_sym.setdefault(r["symbol"], {"n": 0, "target": 0, "stop": 0, "close": 0, "total_r": 0.0})
        s["n"] += 1
        s[r["outcome"]] += 1
        s["total_r"] = round(s["total_r"] + fnum(r["r_net"]), 3)
    log_rows = [{k: r.get(k) for k in ("day", "symbol", "class", "why", "status", "pub_status", "entry_time", "entry",
                                      "stop", "target", "outcome", "exit", "exit_time", "r_net", "act_outcome", "act_r_net",
                                      "p_target", "published_et", "cost_share", "act_cost_share")} for r in sorted(rows, key=lambda r: (r["day"], r["symbol"]), reverse=True)]
    return {
        "started": min((r["day"] for r in rows), default=None), "last_settled": settled[-1]["day"] if settled else None,
        "pending": sum(1 for r in rows if r["status"] == "pending"),
        "no_trade": sum(1 for r in rows if r["status"] == "no_trade"),
        "void": sum(1 for r in rows if r["status"] == "void"),
        "per_r": per_r, "costs": {"stock_pct": cfg_all["journal"]["cost_pct_stock"], "crypto_pct": cfg_all["journal"]["cost_pct_crypto"]},
        "blocked": {"n": len(blocked), "would_r": round(sum(fnum(r["r_net"]) for r in blocked if r.get("r_net") not in (None, "")), 3),
                    "limit_pct": cfg_all["journal"].get("max_cost_share_pct")},
        "timing": {"stock_sessions": len(pubs), "on_time": sum(1 for v in pubs.values() if v)},
        "rule": stats(settled, "r_net", per_r), "actionable": stats(act, "act_r_net", per_r),
        "rule_by_class": group(settled, "class", "r_net", per_r), "act_by_class": group(act, "class", "act_r_net", per_r),
        "rule_by_why": group(settled, "why", "r_net", per_r), "act_by_why": group(act, "why", "act_r_net", per_r),
        "calibration": calib, "by_symbol": by_sym, "log": log_rows[:2000]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pack", required=True)
    ap.add_argument("--config", required=True)
    ap.add_argument("--data", required=True)
    ap.add_argument("--work", default=None, help="dir holding the refresh's charts/ (default: <data>/../_work)")
    ap.add_argument("--now", help="UTC time 'YYYY-MM-DD HH:MM' (testing)")
    a = ap.parse_args()
    cfg_all = json.load(open(a.config))
    tm = engine.load_tm(os.path.abspath(a.pack))
    now = datetime.datetime.strptime(a.now, "%Y-%m-%d %H:%M") if a.now else \
        datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None, second=0, microsecond=0)
    path = os.path.join(a.data, "journal.csv")
    rows = list(csv.DictReader(open(path))) if os.path.exists(path) else []
    before = len(rows)
    work = os.path.abspath(a.work) if a.work else os.path.join(os.path.dirname(os.path.abspath(a.data)), "_work")
    settle(rows, tm, cfg_all["journal"], now, work)
    added = log(rows, a.data, tm, now)
    apply_cost_filter(rows, cfg_all["journal"])
    tmp = path + ".tmp"
    with open(tmp, "w", newline="") as fh:
        w = csv.DictWriter(fh, FIELDS, extrasaction="ignore")
        w.writeheader()
        for r in sorted(rows, key=lambda r: (r["day"], r["symbol"])):
            w.writerow({k: ("" if r.get(k) is None else r.get(k)) for k in FIELDS})
    os.replace(tmp, path)
    sc = scorecard(rows, cfg_all, tm)
    with open(os.path.join(a.data, "scorecard.json"), "w") as fh:
        json.dump(sc, fh, separators=(",", ":"))
    print(json.dumps({"rows_before": before, "added": added, "pending": sc["pending"],
                      "settled": sc["rule"]["n"], "actionable": sc["actionable"]["n"]}))


if __name__ == "__main__":
    main()
