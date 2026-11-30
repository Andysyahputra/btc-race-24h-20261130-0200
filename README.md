# BTC Race 24h — Slow-Trend Momentum Bot

[![make.fun](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/Andysyahputra/btc-race-24h-20261130-0200/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)

Entry for the [BTC race 24h bounty on make.fun](https://make.fun/bounty/btc-race-24h-20261130-0200): a bot trading Coinbase Wrapped BTC (cbBTC) against USDC, minute by minute, on a 24-hour replay.

## Strategy

Slow-trend momentum: EMA(8) cross above SMA(120) with momentum confirmation (close above SMA(20) and above the close 20 bars ago), 30-bar cooldown after each exit. $500 per entry, long only, fully deterministic.

Exits (first hit wins): +100 bps profit target, trend exit on 2 consecutive closes below SMA(120), trailing stop at peak minus max(2.0× ATR(14), 150 bps), max hold 360 bars, entry halt if equity falls below $985.

## Dev-window result (kit harness, grade-local)

- **Net PnL: +8.54 USDC** (+0.85%), fees $2.00
- 5 round trips, 0 rejected, max drawdown 0.52%
- Deterministic: two runs reproduce the action log byte for byte

## Run

`node /bot/main.ts` — Node 22, stdlib only, no network, no clock reads.
