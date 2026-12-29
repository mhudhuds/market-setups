# Market Setups

A static website that applies one trading playbook to US stocks, gold (GLD), silver (SLV) and crypto, from the scan through to a sized order ticket for each asset:

**setup → entry → stop / target → 10,000-replay odds and the real record → position size → risk check → ticket**

It is research and paper trading only. The site cannot place orders.

## How it works

| Piece | What it does |
|---|---|
| `.github/workflows/refresh.yml` | Runs at 9:05 and 10:20 AM New York time on weekdays (you can also start it by hand from the Actions tab). It fetches the [Day Trader skill pack](https://github.com/jakeschincariol/day-trader-skill), pinned to one commit, runs the pipeline and publishes the site to GitHub Pages. |
| `pipeline/refresh.py` | Runs the pack's own tools: the scanner (Nasdaq Trader universe, Yahoo daily charts), the opening-range breakout scan, the Time Machine and the News Monitor. It writes JSON into `site/data/`. |
| `pipeline/engine.py` | Drives the pack's Time Machine code with a choice of session: New York (stocks, GLD, SLV) or the UTC day (crypto, opening range 00:00–00:15 UTC). |
| `pipeline/test_engine.py` | Runs on every refresh. It checks that the engine, set to New York sessions, reproduces the pack's own TSLA numbers exactly. If it does not, the run stops and nothing is published. |
| `pipeline/journal.py` | The trade journal. It logs every plan published at 10:20 ET and settles each one at the next run with the pack's own rule: stop first, then target, else out at the session's last close. Results are net of the costs set in `config.json`. It writes `journal.csv` and `scorecard.json`. It reuses the charts this run's refresh saved (`work/charts`) when they were fetched after the session ended, and fetches only when they weren't. |
| `site/` | The website: plain HTML, CSS and JavaScript with d3, and no external requests. Position sizing and the risk check run in the visitor's browser. |
| `config.json` | The one file you edit: the watchlist, metals, coins, how many breakouts get full coverage, and the default account and risk limits. |

Run data is saved to an orphan branch, `data`, so each run can pick up where the last one stopped. The `main` branch holds only code.

## Setup (one time)

1. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
2. **Actions tab → "Refresh and publish" → Run workflow.** The first run takes about 20–40 minutes, most of it spent fetching about 6,000 daily charts.
3. Your site will be at `https://<your-user>.github.io/market-setups/`.

## Changing what is covered

Edit `config.json` and commit the change. The next run uses it.

- `watchlist`, `metals`, `coins`: these always get a full trade plan. Use Yahoo symbols for coins, for example `"SOL-USD"`.
- `top_breakouts`: how many of the most-traded opening-range breakouts also get a full plan (25 by default).
- `account`: the sliders' starting values ($5,000 and 1%) and the risk limits used by the PASS/BLOCK check.
- `journal`: the assumed costs per side, in percent of price (stocks and ETFs 0.05, crypto 0.10), and `max_cost_share_pct`, the cost filter's limit (20).
- `spread_seeds`: extra Monte Carlo seeds for an odds spread (0 = off; see Limits).

## Scorecard

The Scorecard page keeps two tallies:

- **Rule record:** every trigger of the rule in a published session. This tests the method.
- **Actionable:** only plans that were still open when the page went out, entered at the price the page showed. This is what a reader could actually have traded.

It shows the running total in R and in dollars (at the site's default $5,000 and 1%), with win rate, drawdown and Sharpe by asset class and by why each asset was covered. It also compares the Time Machine's predicted odds with what happened. The whole journal can be downloaded as `data/journal.csv`.

**Cost filter.** The risk check blocks any plan whose round-trip cost (2 × cost × entry) is more than `max_cost_share_pct` (20%) of its risk (entry − stop). This applies to every asset class. Blocked plans still show on the site, marked "Blocked: costs". The journal records them but leaves them out of both tallies, and the Scorecard shows what they would have made. The filter is re-applied to the whole journal on every run, so changing the limit re-scores everything.

**Publish timing.** GitHub can start scheduled runs hours late. Each plan is logged with its real publish time, and the Scorecard says how many stock sessions went out by 10:45 AM ET.

Expect roughly 200 trades (4–8 weeks) before the numbers mean much. If the earlier data can't be restored, the workflow stops rather than overwrite the journal.

## Limits

- **Yahoo Finance data is free and unofficial.** If Yahoo throttles GitHub's servers, the run still publishes but the header says "partial data".
- **Odds come from each asset's own last ~60 days of 5-minute bars.** They cannot see earnings, news or a change in market regime.
- **The crypto plans adapt the pack's method.** The pack is built for New York market hours. Here the same code runs on UTC days, and that adaptation is checked against the pack's published numbers.
- **Bars are sanity-checked, not guaranteed.** Bad bars (high below open or close, low above them) and possible splits (a jump of more than 2× or less than 0.5× between bars, including overnight) in the 60-day window are flagged per asset (`data_flags`) and listed in the run notes. Odds for a flagged asset are less reliable.
- **The odds are estimates from about 59 past sessions of the asset itself.** Simulation noise at 10,000 replays is only about ±0.5 points; the larger uncertainty comes from having only about 59 sessions to learn from. Setting `spread_seeds` in `config.json` adds `p_target_sd` and `p_stop_sd` to the data, but each seed adds roughly 0.4 s per stock and 1.5–2 s per coin, so it is off by default.
- **GitHub may run scheduled jobs late at busy times.** Runs that start 10:16 AM ET or later use the opening-range mode, whatever slot they were scheduled for.

## Credits

- [Day Trader skill pack](https://github.com/jakeschincariol/day-trader-skill) by Jake Schincariol, MIT licence. It is fetched at run time and not copied into this repo.
- [d3](https://d3js.org) 7.9.0, ISC licence, vendored in `site/vendor/`.
