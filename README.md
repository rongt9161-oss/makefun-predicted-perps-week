[![make.fun bounty](https://make.fun/badge/predicted-perps-week-01.svg)](https://make.fun/bounty/predicted-perps-week-01)
[![rank](https://make.fun/badge/predicted-perps-week-01/rongt9161-oss/makefun-predicted-perps-week/rank.svg)](https://make.fun/bounty/predicted-perps-week-01)
[![reward](https://make.fun/badge/predicted-perps-week-01/rongt9161-oss/makefun-predicted-perps-week/reward.svg)](https://make.fun/bounty/predicted-perps-week-01)

# Steady Basis — predicted-perps-week-01

Low-leverage live paper-trading bot for the predicted.gg crypto perps
week race (make.fun `predicted-perps-week-01`). Rank key is annualized
MPPM (gamma=10), so the strategy keeps notional small and steady rather
than chasing raw profit with leverage.

## Strategy

- Diversified perp exposure across BTC, ETH and SOL
  (`*-PERP.HYPERLIQUID`), total notional capped near 18% of equity
  (each leg at most 15%).
- Entry in three clips, then small scheduled BTC clips every 6 hours to
  keep activity above the 10-fill gate without churn.
- Hard risk guards: per-leg stop at -3% from entry, take-profit trim at
  +4%, portfolio stop at -1% of starting equity, full flatten before
  the window closes.
- Every race order is tagged `mf1.<commit8>.<n>`; the agent is bound by
  the signed receipt in `PREDICTED.json`.

## Layout

- `main.py` — sandbox entrypoint, copies `PREDICTED.json` to `/output`.
- `node/bot.mjs` — the live bot (Node 22, stdlib only), run outside the
  sandbox against https://api.predicted.gg with `CT_API_KEY` and
  `RACE_COMMIT8` in the environment. No secrets are committed.
