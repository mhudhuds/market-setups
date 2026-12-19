"""The engine, set to New York sessions, must reproduce the Day Trader pack's own TSLA Time Machine
numbers on the pack's fixture (TSLA 5-minute bars to 19 Oct 2026 10:50 ET):
target first 29.38 %, stop first 25.48 %, neither 45.14 %; history 33 triggers: 13 target, 15 stop, 5 close.

  python3 pipeline/test_engine.py PACK_DIR
"""
import datetime, gzip, json, os, sys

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
