// BTC race bot — btc-race-24h-20261130-0200
//
// Strategy: slow-trend momentum on 1-minute cbBTC/USDC bars.
//   Entry: EMA(8) of closes crosses above SMA(120) (multi-hour trend turn),
//          with a 30-bar cooldown after any exit so whipsaw re-entries are skipped,
//          and two momentum confirmations: close above SMA(20) and above the
//          close 20 bars ago, so a cross fired by a flat drift does not enter.
//   Size:  $500 per entry (five $100 clips in a single order), only while equity >= $985.
//   Exits (first hit wins):
//     - profit target +100 bps vs the fill price,
//     - trend exit: TWO consecutive closes back below SMA(120) (one noisy bar
//       dipping under the average does not end the trade),
//     - trailing stop: peak since entry minus max(2.0x ATR(14), 150 bps), ratchets up only,
//     - hard max hold 360 bars.
//   Long only, fully deterministic: no randomness, no wall clock, no environment,
//   no file reads; every decision is a pure function of the bars and fills seen.
//
// Protocol: agent-fun/bars-replay/v1, NDJSON on stdin/stdout. One reply per batch,
// echoing its seq. Fills land at the next bar's open; position state is derived
// from the harness-reported fills and account, never from assumed fills.

import * as readline from 'node:readline';

type Bar = { t: number; o: number; h: number; l: number; c: number };
type Fill = { client_id: string; side: string; status: string; price: string; qty: string; notional_quote_units: string };
type Account = { cash_quote_units: string; positions: { symbol: string; qty: string; cost_quote_units: string }[]; equity_quote_units: string };

const SYMBOL = 'CBBTC';
const QUOTE_SCALE = 6; // micro-USDC per USDC; hello carries it, we read it at runtime
const TARGET_BPS = 100;
const TRAIL_ATR_MULT = 2.0;
const TRAIL_FLOOR_BPS = 150;
const MAX_HOLD_BARS = 360;
const COOLDOWN_BARS = 30;
const ENTRY_SIZE_USD = 500;
const MIN_CLIP_USD = 100;
const HALT_EQUITY_USD = 985;
const MAX_SLIPPAGE_BPS = 100;
const WARMUP_BARS = 130; // SMA(120) needs 120 closes + margin

let priceScale = 5;
let qtyScale = 8;
let quoteScale = 6;
let warmupBars = 0;
let seqCounter = 0;

const closes: number[] = [];
const bars: Bar[] = [];
let ema8 = 0;
let ema8Prev = 0;
let sma120 = 0;
let sma120Prev = 0;
let sma20 = 0;
let atr14 = 0;

// Position state, derived from fills.
let inPosition = false;
let entryPrice = 0; // dollars, from the fill
let entryBar = 0;
let peak = 0; // highest high since entry, dollars
let holdBars = 0;
let lastExitBar = -1e9;
let positionQty = '0';

function dollars(priceStr: string): number {
  return Number(priceStr) / Math.pow(10, priceScale);
}

function toQuoteUnits(usd: number): string {
  return String(Math.round(usd * Math.pow(10, quoteScale)));
}

function onBar(b: Bar): void {
  bars.push(b);
  closes.push(b.c);
  const i = bars.length - 1;
  // EMA(8)
  if (i === 0) {
    ema8 = b.c;
  } else {
    const k = 2 / (8 + 1);
    ema8Prev = ema8;
    ema8 = b.c * k + ema8 * (1 - k);
  }
  // SMA(120)
  if (closes.length >= 120) {
    let s = 0;
    for (let j = closes.length - 120; j < closes.length; j++) s += closes[j];
    sma120Prev = sma120;
    sma120 = s / 120;
  }
  // SMA(20)
  if (closes.length >= 20) {
    let s = 0;
    for (let j = closes.length - 20; j < closes.length; j++) s += closes[j];
    sma20 = s / 20;
  }
  // ATR(14), Wilder smoothing on true range
  const tr = i === 0
    ? b.h - b.l
    : Math.max(b.h - b.l, Math.abs(b.h - closes[i - 1]), Math.abs(b.l - closes[i - 1]));
  atr14 = i === 0 ? tr : (atr14 * 13 + tr) / 14;
  if (inPosition) {
    holdBars++;
    if (b.h > peak) peak = b.h;
  }
}

function onFill(f: Fill): void {
  if (f.status !== 'filled') return;
  if (f.side === 'buy') {
    inPosition = true;
    entryPrice = dollars(f.price);
    entryBar = bars.length - 1;
    peak = entryPrice;
    holdBars = 0;
    positionQty = f.qty;
  } else if (f.side === 'sell') {
    inPosition = false;
    entryPrice = 0;
    peak = 0;
    holdBars = 0;
    positionQty = '0';
    lastExitBar = bars.length - 1;
  }
}

function decide(seq: number, account: Account): { type: string; seq: number; orders: unknown[] } {
  const orders: unknown[] = [];
  const barIndex = bars.length - 1;
  const cashUsd = Number(account.cash_quote_units) / Math.pow(10, quoteScale);
  const equityUsd = Number(account.equity_quote_units) / Math.pow(10, quoteScale);
  // Keep positionQty in sync with the account (authoritative).
  if (account.positions.length === 0) {
    if (inPosition) {
      inPosition = false;
      entryPrice = 0;
      peak = 0;
      holdBars = 0;
    }
    positionQty = '0';
  } else {
    positionQty = account.positions[0].qty;
  }

  if (barIndex < 0 || barIndex < warmupBars || barIndex < WARMUP_BARS) {
    return { type: 'reply', seq, orders };
  }
  const c = closes[barIndex];

  if (inPosition) {
    const unrlBps = (c / entryPrice - 1) * 10000;
    const trailStop = peak - Math.max(TRAIL_ATR_MULT * atr14, (peak * TRAIL_FLOOR_BPS) / 10000);
    const targetHit = unrlBps >= TARGET_BPS;
    const trendExit = c < sma120 && closes[barIndex - 1] < sma120Prev;
    const stopHit = c <= trailStop;
    const timeExit = holdBars >= MAX_HOLD_BARS;
    if (targetHit || trendExit || stopHit || timeExit) {
      seqCounter++;
      orders.push({
        side: 'sell',
        client_id: `sell-${seqCounter}`,
        symbol: SYMBOL,
        qty: positionQty,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
    }
    return { type: 'reply', seq, orders };
  }

  // Flat: consider an entry.
  if (equityUsd < HALT_EQUITY_USD) return { type: 'reply', seq, orders };
  if (barIndex - lastExitBar < COOLDOWN_BARS) return { type: 'reply', seq, orders };
  const crossedUp = ema8 > sma120 && ema8Prev <= sma120Prev;
  const momentumOk = c > sma20 && c > closes[barIndex - 20];
  if (!crossedUp || !momentumOk) return { type: 'reply', seq, orders };
  const sizeUsd = Math.min(ENTRY_SIZE_USD, Math.floor(cashUsd / MIN_CLIP_USD) * MIN_CLIP_USD);
  if (sizeUsd < MIN_CLIP_USD) return { type: 'reply', seq, orders };
  seqCounter++;
  orders.push({
    side: 'buy',
    client_id: `buy-${seqCounter}`,
    symbol: SYMBOL,
    notional_quote_units: toQuoteUnits(sizeUsd),
    max_slippage_bps: MAX_SLIPPAGE_BPS,
  });
  return { type: 'reply', seq, orders };
}

async function main(): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg: { type: string; seq?: number; seed?: string; symbols?: { symbol: string; price_scale: number; qty_scale: number }[]; capital?: { quote_scale: number }; warmup_bars?: number; bars?: { symbol: string; t: number; o: string; h: string; l: string; c: string }[]; fills?: Fill[]; account?: Account };
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.type === 'hello') {
      const sym = (msg.symbols ?? []).find((s) => s.symbol === SYMBOL);
      if (sym) {
        priceScale = sym.price_scale;
        qtyScale = sym.qty_scale;
      }
      if (msg.capital) quoteScale = msg.capital.quote_scale;
      if (typeof msg.warmup_bars === 'number') warmupBars = msg.warmup_bars;
      continue;
    }
    if (msg.type === 'done') {
      break;
    }
    if (msg.type === 'batch') {
      const seq = msg.seq ?? 0;
      for (const f of msg.fills ?? []) onFill(f);
      for (const raw of msg.bars ?? []) {
        if (raw.symbol !== SYMBOL) continue;
        onBar({
          t: raw.t,
          o: dollars(raw.o),
          h: dollars(raw.h),
          l: dollars(raw.l),
          c: dollars(raw.c),
        });
      }
      const reply = decide(seq, msg.account ?? { cash_quote_units: '0', positions: [], equity_quote_units: '0' });
      process.stdout.write(JSON.stringify(reply) + '\n');
    }
  }
}

main().catch(() => {
  process.exit(1);
});
