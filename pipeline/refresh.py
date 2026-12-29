#!/usr/bin/env python3
"""Refresh the market-setups site data with the Day Trader skill pack's own tools. Standard library only.

  python3 pipeline/refresh.py --pack PACK_DIR --config config.json --out site/data [--mode auto|premarket|orb]

1. Scans (the pack's trader-scanner): universe -> daily closes for every US stock -> the most-traded
   `liquid_top` at $5+, plus the metals and coins -> daily setups. In orb mode (after 10:15 AM ET on a
   trading day) also the opening-range breakout scan of that list and the metals.
2. Full trade pipeline for the covered assets (watchlist, metals, coins, and the `top_breakouts`
   most-traded opening-range breakouts): today's opening range, entry, stop (range midpoint), 1:1 target,
   10,000 replays and the rule's record over ~59 past sessions, via engine.py (the pack's own Time Machine
   code; coins on UTC days, see engine.py). Sizing and the risk check run in the browser.
3. Headlines (the pack's trader-news, Yahoo feeds; no SEC filings) for what fired, metals and coins.
Writes JSON into --out. A scan is a list of charts that match a rule, not a list of things to buy.

Each covered asset's fetched chart is also saved to <work>/charts/<sym>.json, so the journal step of the
same run settles from the data this run fetched instead of downloading it again.
"""
import argparse, datetime, glob, json, math, os, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import engine  # noqa: E402

LABEL = {"breakout_20d": "20-day breakout", "bull_flag": "Bull flag", "reclaim_ma20": "Reclaimed 20-day avg",
         "oversold": "Oversold (RSI<30)", "oversold_bounce": "Oversold bounce"}

ap = argparse.ArgumentParser()
ap.add_argument("--pack", required=True)
ap.add_argument("--config", required=True)
ap.add_argument("--out", required=True)
ap.add_argument("--mode", default="auto", choices=["auto", "premarket", "orb"])
ap.add_argument("--pause", type=float, default=0.25)
ap.add_argument("--work", default=None, help="scratch + state dir (default: <out>/../_work); keep it out of the published site")
A = ap.parse_args()
PACK, OUT = os.path.abspath(A.pack), os.path.abspath(A.out)
CFG = json.load(open(A.config))
WORK = os.path.abspath(A.work) if A.work else os.path.join(os.path.dirname(OUT), "_work")
os.makedirs(WORK, exist_ok=True)
os.makedirs(os.path.join(OUT, "asset"), exist_ok=True)
CHARTS = os.path.join(WORK, "charts")
os.makedirs(CHARTS, exist_ok=True)
sys.path.insert(0, os.path.join(PACK, "trader-scanner"))
import scan  # noqa: E402  the pack's own scanner
tm = engine.load_tm(PACK)

NOW = datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
ET = scan.to_eastern(NOW)
SESS = scan.session(ET.date())
mode = A.mode
if mode == "auto":  # off-hours (weekend, holiday) runs replay the last trading day's opening range
    mode = "premarket" if SESS and ET.time() < datetime.time(10, 16) else "orb"
notes = []


def dump(path, doc):
    full = os.path.join(OUT, path)
    with open(full, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, separators=(",", ":"))


def tool(*args, timeout=900):
    p = subprocess.run([sys.executable, "-I", *args], cwd=WORK, capture_output=True, text=True, timeout=timeout)
    return p.returncode, p.stdout, p.stderr


def r(x, n=2):
    return None if x is None or (isinstance(x, float) and (math.isnan(x) or math.isinf(x))) else round(x, n)


def rp(x):
    return r(x, 6 if x is not None and abs(x) < 1 else 4 if x is not None and abs(x) < 10 else 2)


# ---------------------------------------------------------------- 1. scans
code, out, err = tool(os.path.join(PACK, "trader-scanner/scan.py"), "universe", "--out", "universe.txt")
if code != 0:
    sys.exit("universe failed: " + (err or out)[-400:])
universe = scan.symbols_from_file(os.path.join(WORK, "universe.txt"))
metals, coins, watch = CFG["metals"], [c.upper() for c in CFG["coins"]], [w.upper() for w in CFG["watchlist"]]
data, failed = scan.fetch_spark(universe + metals + coins, "3mo", "1d", A.pause)
print("spark: %d fetched, %d failed" % (len(data), len(failed)), file=sys.stderr)


def dvol(sym):
    m = (data.get(sym) or {}).get("meta") or {}
    return (m.get("regularMarketPrice") or 0) * (m.get("regularMarketVolume") or 0), m.get("regularMarketPrice")


ranked = sorted((s for s in universe if s in data and (dvol(s)[1] or 0) >= 5), key=lambda s: -dvol(s)[0])
liquid = list(dict.fromkeys(ranked[:CFG["liquid_top"]] + [w for w in watch if w in data]))
with open(os.path.join(WORK, "liquid.txt"), "w") as fh:
    fh.write("\n".join(liquid + metals) + "\n")

board, closes, dates = [], {}, {}
for sym in liquid + metals + coins:
    s = data.get(sym)
    if not s:
        continue
    bars = scan.daily_closes(s, NOW)
    if len(bars) < scan.MIN_DAILY_BARS:
        continue
    c = [x for _, x in bars]
    tags, nums = scan.find_setups(c)
    dates[bars[-1][0]] = dates.get(bars[-1][0], 0) + 1
    board.append({"symbol": sym, "class": "Crypto" if sym in coins else "Metal ETF" if sym in metals else "Stock",
                  "close": rp(c[-1]), "close_date": bars[-1][0].isoformat(),
                  "chg_1d_pct": r((c[-1] / c[-2] - 1) * 100), "chg_20d_pct": r((c[-1] / c[-21] - 1) * 100),
                  "rsi": r(nums["rsi"], 1), "ma20": rp(nums["ma20"]), "high20": rp(nums["high20"]),
                  "dollar_vol_m": r(dvol(sym)[0] / 1e6, 1), "setups": [LABEL[t] for t in tags], "orb_at": None})
    closes[sym] = [[d.isoformat(), rp(x)] for d, x in bars[-60:]]
through = max(dates, key=lambda d: (dates[d], d)).isoformat() if dates else None
by = {b["symbol"]: b for b in board}

# opening-range scan
orb_path = os.path.join(OUT, "orb.json")
prev_orb = json.load(open(orb_path)) if os.path.exists(orb_path) else {"day": None, "rows": []}
orb = prev_orb
if SESS:
    orb_day = ET.date().isoformat()
else:
    orb_day = ET.date() - datetime.timedelta(days=1)
    while not scan.session(orb_day):
        orb_day -= datetime.timedelta(days=1)
    orb_day = orb_day.isoformat()
if mode == "orb":
    code, out, err = tool(os.path.join(PACK, "trader-scanner/scan.py"), "orb", "--universe", "liquid.txt", "--now", orb_day + " 10:15",
                          "--min-price", "5", "--max-confirm", str(CFG["orb_max_confirm"]), "--out", "orb_wl.json", "--json", "--quiet")
    try:
        doc = json.loads(out)
        orb = {"day": orb_day, "scanned": doc.get("scanned"), "rows": [
            {"symbol": h["symbol"], "class": "Metal ETF" if h["symbol"] in metals else "Stock", "at": h["at"],
             "price": h["price"], "or_high": h["or_high"], "or_low": h["or_low"], "pct_over": h["pct_over"],
             "width_pct": r((h["or_high"] - h["or_low"]) / h["or_high"] * 100),
             "dollar_vol_m": (by.get(h["symbol"]) or {}).get("dollar_vol_m")} for h in doc.get("hits", [])]}
        if doc.get("counts", {}).get("unconfirmed"):
            notes.append("%d opening-range candidates were not confirmed." % doc["counts"]["unconfirmed"])
    except ValueError:
        notes.append("The opening-range scan failed; showing the previous one. " + (err or out)[-160:])
if orb.get("day") == orb_day:
    for h in orb["rows"]:
        if h["symbol"] in by:
            by[h["symbol"]]["orb_at"] = h["at"]

# ---------------------------------------------------------------- 2. full pipeline on the covered assets
top = [h["symbol"] for h in sorted(orb["rows"], key=lambda x: -(x["dollar_vol_m"] or 0))][:CFG["top_breakouts"]] \
    if mode == "orb" else []
covered = list(dict.fromkeys(watch + metals + coins + top))
ny, utc = engine.Session("ny", tm), engine.Session("utc", tm)
ny_day = orb_day  # today on a trading day, else the last trading day
def bar_end(t):  # bar END time, matching the entry time the site shows
    m = int(t[:2]) * 60 + int(t[3:]) + 5
    return "24:00" if m >= 1440 else "%02d:%02d" % (m // 60, m % 60)


def so_far(o):
    """What the session's own bars after the entry did: 'target', 'stop' (both in one bar counts as stop) or 'open'."""
    if o.get("status") != "triggered":
        return None
    for b in (x for x in o["bars"] if x["slot"] > o["entry_slot"]):
        if b["low"] <= o["stop"]:
            return {"hit": "stop", "time": bar_end(b["time"])}
        if b["high"] >= o["target"]:
            return {"hit": "target", "time": bar_end(b["time"])}
    return {"hit": None, "time": None}
cov_rows = []
for sym in covered:
    is_coin = sym in coins
    try:
        res = tm.chart_result(tm.fetch_chart(sym), sym)
        o = engine.run(tm, utc if is_coin else ny, res, NOW, day=NOW.date().isoformat() if is_coin else ny_day,
                       spread_seeds=CFG.get("spread_seeds", 0))
        with open(os.path.join(CHARTS, sym.replace("/", "_") + ".json"), "w") as fh:  # for the journal step
            json.dump({"fetched_utc": NOW.strftime("%Y-%m-%dT%H:%MZ"), "result": res}, fh)
    except Exception as e:  # one asset failing does not stop the run
        o = {"status": "error", "error": str(e)[:200]}
    time.sleep(tm.PAUSE)
    b = by.get(sym, {"symbol": sym, "class": "Crypto" if is_coin else "Metal ETF" if sym in metals else "Stock"})
    why = ("watchlist" if sym in watch else "metal" if sym in metals else "coin" if is_coin else "top breakout")
    mc, hi = o.get("mc") or {}, o.get("history") or {}
    row = {"symbol": sym, "class": b["class"], "why": why, "status": o["status"], "day": o.get("day"),
           "session": "UTC day" if is_coin else "New York session", "close": b.get("close"),
           "entry": o.get("entry"), "stop": o.get("stop"), "target": o.get("target"), "entry_time": o.get("entry_time"),
           "p_target": mc.get("p_target"), "p_stop": mc.get("p_stop"), "p_neither": mc.get("p_neither"),
           "p_target_sd": mc.get("p_target_sd"), "p_stop_sd": mc.get("p_stop_sd"),
           "avg_R": mc.get("avg_R"), "hist_triggered": hi.get("triggered"), "hist_target": hi.get("target"),
           "hist_stop": hi.get("stop"), "hist_close": hi.get("close"), "hist_avg_R": hi.get("avg_R"),
           "data_flags": o.get("data_flags") or [], "verdict": o.get("verdict"),
           "error": o.get("error") or o.get("mc_error"), "setups": b.get("setups", [])}
    row["so_far"] = so_far(o)
    if o.get("status") == "triggered":  # round-trip cost as a share of the risk; the risk check blocks above the limit
        cpct = CFG["journal"]["cost_pct_crypto" if is_coin else "cost_pct_stock"] / 100
        row["cost_share"] = round(2 * cpct * o["entry"] / (o["entry"] - o["stop"]), 4)
        row["cost_blocked"] = row["cost_share"] > CFG["journal"].get("max_cost_share_pct", 100) / 100
    cov_rows.append(row)
    doc = dict(o, symbol=sym, board=b, why=why, closes=closes.get(sym, []))
    for k in ("bars",):
        doc[k] = [{kk: (rp(v) if kk not in ("time", "volume", "slot") else v) for kk, v in x.items()} for x in o.get("bars", [])]
    dump("asset/%s.json" % sym.replace("/", "_"), doc)
    print("pipeline %-9s %s" % (sym, o["status"]), file=sys.stderr)
flagged = [c["symbol"] for c in cov_rows if c.get("data_flags")]
if flagged:
    notes.append("Data warnings on %s (bad bar or possible split in the last 60 days; odds less reliable)." % ", ".join(flagged))
for f in glob.glob(os.path.join(OUT, "asset", "*.json")):  # drop assets no longer covered
    if os.path.basename(f)[:-5] not in {c.replace("/", "_") for c in covered}:
        os.remove(f)

# ---------------------------------------------------------------- 3. news
def score(x):
    return (-(len(x["setups"]) + (1 if x["orb_at"] else 0)), -(x["dollar_vol_m"] or 0))
fired = [x["symbol"] for x in sorted(board, key=score) if x["setups"] or x["orb_at"]]
tickers = list(dict.fromkeys([s for s in fired if s not in coins][:CFG["news_top"]] + covered))
news = []
code, out, err = tool(os.path.join(PACK, "trader-news/news.py"), "--tickers", *tickers, "--hours", "24", "--no-sec",
                      "--no-moves", "--dry-run", "--all", "--json", "--state", "news-state.json", timeout=1200)
try:
    seen = set()
    for it in json.loads(out).get("items", []):
        if (it["ticker"], it["title"]) in seen:
            continue
        seen.add((it["ticker"], it["title"]))
        t = scan.to_eastern(datetime.datetime.fromisoformat(it["time"]).astimezone(datetime.timezone.utc).replace(tzinfo=None))
        link = it.get("link") or ""
        news.append({"ticker": it["ticker"], "time_et": t.strftime("%Y-%m-%d %H:%M"), "title": it["title"],
                     "tags": it.get("tags") or [], "link": link if link.startswith(("https://", "http://")) else ""})
except ValueError:
    notes.append("Headlines failed to load this run.")
news.sort(key=lambda n: n["time_et"], reverse=True)
for sym in covered:  # each asset page carries its own headlines
    p = os.path.join(OUT, "asset", sym.replace("/", "_") + ".json")
    d = json.load(open(p))
    d["news"] = [n for n in news if n["ticker"] == sym][:15]
    dump("asset/%s.json" % sym.replace("/", "_"), d)

# ---------------------------------------------------------------- index files
cov_by = {c["symbol"]: c for c in cov_rows}
opps = []
for b in board:
    sig = list(b["setups"]) + (["Opening-range breakout " + b["orb_at"]] if b["orb_at"] else [])
    c = cov_by.get(b["symbol"])
    if c and c["status"] == "triggered" and b["class"] == "Crypto":
        sig.append("UTC-range breakout " + (c["entry_time"] or "") + " UTC")
    if not sig:
        continue
    opps.append({"symbol": b["symbol"], "class": b["class"], "signals": sig, "close": b["close"],
                 "chg_1d_pct": b["chg_1d_pct"], "rsi": b["rsi"], "dollar_vol_m": b["dollar_vol_m"],
                 "covered": bool(c), "p_target": c and c["p_target"], "p_stop": c and c["p_stop"]})
opps.sort(key=lambda o: (-len(o["signals"]), -(o["dollar_vol_m"] or 0)))
classes = []
for cl in ("Stock", "Metal ETF", "Crypto"):
    xs = [b for b in board if b["class"] == cl]
    classes.append({"class": cl, "scanned": len(xs), "fired": sum(1 for b in xs if b["setups"] or b["orb_at"]
                    or (cl == "Crypto" and (cov_by.get(b["symbol"]) or {}).get("status") == "triggered"))})
setups = [{"setup": v, "charts": sum(1 for b in board if v in b["setups"])} for v in LABEL.values()]
setups.append({"setup": "Opening-range breakout", "charts": len(orb["rows"]) if orb.get("day") == orb_day else 0})
pack_sha = subprocess.run(["git", "-C", PACK, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
nfail = len([s for s in failed if s in set(universe + metals + coins)])
dump("board.json", board)
dump("orb.json", orb)
dump("opps.json", opps)
dump("covered.json", cov_rows)
dump("news.json", news)
dump("config.json", {"account": CFG["account"], "journal": CFG["journal"]})
dump("summary.json", {
    "run_at_et": ET.strftime("%Y-%m-%d %H:%M"), "run_at_utc": NOW.strftime("%Y-%m-%dT%H:%M:%SZ"), "mode": mode,
    "closes_through": through, "orb_day": orb.get("day"), "universe_n": len(universe), "liquid_n": len(liquid),
    "scanned_n": len(board), "orb_hits": len(orb["rows"]), "covered_n": len(cov_rows),
    "triggered_n": sum(1 for c in cov_rows if c["status"] == "triggered"), "news_n": len(news),
    "fetch_failed": nfail, "partial": nfail > len(universe) * 0.05, "notes": notes,
    "classes": classes, "setups": setups, "pack_sha": pack_sha})
print(json.dumps({"mode": mode, "board": len(board), "orb": len(orb["rows"]), "covered": len(cov_rows),
                  "news": len(news), "notes": notes}))
