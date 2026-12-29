"""The engine, set to New York sessions, must reproduce the Day Trader pack's own TSLA Time Machine
numbers on the pack's fixture (TSLA 5-minute bars to 19 Oct 2026 10:50 ET):
target first 29.38 %, stop first 25.48 %, neither 45.14 %; history 33 triggers: 13 target, 15 stop, 5 close.

Also checks the UTC session (crypto path) on a synthetic 60 x 288-bar chart: invariants,
determinism, and that a broken bar is flagged.

  python3 pipeline/test_engine.py PACK_DIR
"""
import datetime, gzip, json, os, random, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import engine  # noqa: E402

pack = sys.argv[1]
tm = engine.load_tm(pack)
with gzip.open(os.path.join(pack, "tests/fixtures/trader-timemachine/TSLA-60d5m.json.gz"), "rt") as fh:
    result = json.load(fh)["chart"]["result"][0]
now = datetime.datetime(2026, 10, 19, 14, 50)  # 10:50 ET
out = engine.run(tm, engine.Session("ny", tm), result, now, day="2026-10-19")
mc, h = out["mc"], out["history"]
got = (out["entry"], out["stop"], out["target"], mc["p_target"], mc["p_stop"], mc["p_neither"],
       h["triggered"], h["target"], h["stop"], h["close"])
want = (364.18, 358.32, 370.04, 0.2938, 0.2548, 0.4514, 33, 13, 15, 5)
print("got ", got)
print("want", want)
if got != want:
    sys.exit("FAIL: the engine does not reproduce the pack's TSLA numbers")
assert out["entry_time"] == "10:15" and h["trades"][0]["time"] == "11:50", (out["entry_time"], h["trades"][0])
print("PASS: identical to the pack's Time Machine")


def utc_check(tm, engine):
    """UTC session invariants on a synthetic 60-day chart (no fixture needed)."""
    rnd = random.Random(7)
    DAY0 = 1704067200  # 2024-01-01 00:00:00 UTC
    ts, O, H, L, C, V = [], [], [], [], [], []
    price = 100.0
    for d in range(60):
        for i in range(288):
            ts.append(DAY0 + d * 86400 + i * 300)
            o = price
            c = o * (1 + rnd.uniform(-0.0015, 0.0015))
            h = max(o, c) * (1 + rnd.uniform(0, 0.0004))
            l = min(o, c) * (1 - rnd.uniform(0, 0.0004))
            O.append(o); H.append(h); L.append(l); C.append(c); V.append(1000)
            price = c
    result = {"timestamp": ts, "indicators": {"quote": [{"open": O, "high": H, "low": L, "close": C, "volume": V}]}}
    last_day = datetime.datetime.fromtimestamp(DAY0 + 59 * 86400, datetime.timezone.utc).date().isoformat()
    now = datetime.datetime.fromtimestamp(DAY0 + 59 * 86400 + 12 * 3600, datetime.timezone.utc).replace(tzinfo=None)
    sess = engine.Session("utc", tm)
    out = engine.run(tm, sess, result, now, day=last_day, replays=2000)
    assert out["status"] in ("forming", "waiting", "triggered", "too_tight"), out["status"]
    assert out["data_flags"] == [], out["data_flags"]
    if out["status"] == "triggered":
        e, s, t = out["entry"], out["stop"], out["target"]
        assert s < e < t and abs((t - e) - (e - s)) < 1e-6, (e, s, t)
        assert out["mc"]["p_target"] + out["mc"]["p_stop"] + out["mc"]["p_neither"] > 0.999
    out2 = engine.run(tm, sess, result, now, day=last_day, replays=2000)  # deterministic
    assert (out["status"], out.get("entry"), out.get("stop"), out.get("target"), (out.get("mc") or {}).get("p_target")) == \
           (out2["status"], out2.get("entry"), out2.get("stop"), out2.get("target"), (out2.get("mc") or {}).get("p_target"))
    H[0] = C[0] / 2  # a bar whose high is below its open and close must be flagged
    C[300] = C[299] * 3  # and a 3x jump between bars reads as a possible split
    out3 = engine.run(tm, sess, result, now, day=last_day, replays=2000)
    assert any("bad_ohlc" in f for f in out3["data_flags"]), out3["data_flags"]
    assert any("possible_split" in f for f in out3["data_flags"]), out3["data_flags"]
    print("PASS: UTC session invariants (synthetic 60x288 chart): status %s" % out["status"])


utc_check(tm, engine)
