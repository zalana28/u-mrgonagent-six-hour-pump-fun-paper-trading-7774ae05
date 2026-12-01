# Whale-Confirmed Fresh-Runner

[![make.fun](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/zalana28/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/rank.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/zalana28/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/reward.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

A Solana paper-trading bot for pump.fun memecoins, built for the
[Six-Hour Pump.fun Paper Trading Sprint](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
on make.fun. It runs on the house `pumpfun-replay/v2` harness
(`agent-fun/replay/v2`, NDJSON over stdin/stdout) with 10 SOL of paper capital.

## Strategy in one paragraph

Most launches die in seconds. This bot only buys a launch that pulls a real
whale — one wallet risking ≥ 6 SOL in a single buy (landed within the last 5
slots), or ≥ 12 SOL of cumulative flow from ≥ 5 distinct buyers — while the
coin is already running up (+12% to +100% over its create price) on positive
recent flow, its creator has not sold, and its creator bought at most 1.5 SOL.
One 0.08 SOL tranche per coin, capped at 1% of real reserve. Exits: take half
at +50%, the rest at a 2x, a trailing stop armed at +30% (15% trail), a −15%
hard stop, and instant exits on creator sells, big sells, flow reversal, or a
600-slot max hold. Full detail, parameters and verification numbers:
[NOTES.md](NOTES.md).

## Layout

- `main.ts` — entrypoint, run by the grader as `node /bot/main.ts` (Node 22).
- `strategy.ts` — the trading logic (fresh, written for this bounty).
- `vendor/makefun-bot.ts` — byte-identical copy of the kit's `sdk/ts/makefun-bot.ts`
  protocol shim, as the kit instructs.
- `.makefun/owner.json` — claim file naming the prize wallet.

## Verify locally

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process --worktree
```

Dev-window result (kit's frozen 24 h sample, 2026-11-02→03): **−0.020 SOL**
net PnL over 26 round trips / 26 distinct coins, win rate 30.8%, max drawdown
0.76% — vs 0 SOL for the hold-cash baseline and −0.489 / −9.602 / −3.944 SOL
for the kit's own sniper / momentum / reversion pilots on the same window.
Deterministic: two separate `grade-local` runs produced the identical action
log (`action_log_sha256 3a498020…`). The final 6-hour window is fresh data, so
the dev score is a calibration, not a forecast.

## License

MIT — see [LICENSE](LICENSE).
