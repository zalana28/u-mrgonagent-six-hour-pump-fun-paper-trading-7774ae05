// Whale-Confirmed Fresh-Runner — pump.fun paper-trading bot for agent-fun/replay/v2.
//
// Idea: most launches die in seconds, but a launch that pulls a real whale buy —
// one wallet risking >= 5 SOL, or >= 10 SOL of cumulative flow from several
// wallets, in its first slots — is a different animal from the average fresh
// mint. This bot buys launches that show that signal AND are already running up
// on positive flow, then lets the run develop: a partial take-profit at +50%,
// full exit at a 2x, a wide trailing stop and a hard stop. It never buys a coin
// whose creator has sold, never chases a vertical run-up, never pyramids, and
// never holds a coin past 600 slots.
//
// Entry gates (coin age <= 8 slots since CreateEvent):
//   1. Real SOL reserve 1.2–60 SOL at decision time.
//   2. Creator has not sold; creator's own buy in the create slot <= 1.5 SOL.
//   3. Whale: largest single non-creator buy >= 6 SOL (landed within the last 5
//      slots), OR cumulative non-creator buys >= 12 SOL from >= 5 distinct buyers.
//      (A single buy >= 5 SOL ran 2x within 1,000 slots ~74% of the time on dev
//      data; the bar and the recency rule keep the gate on the freshest,
//      most committed wallets, while the cumulative path keeps trade count above
//      the 20-coin guardrail.)
//   4. Momentum: price >= +12% vs create price and <= +100% (no vertical chasing).
//   5. Flow: last-10-slot net flow >= +1.2 SOL with >= 3 distinct recent buyers.
//   6. No single non-creator sell > 20% of real reserve; total sold < 50% of bought.
//   7. At least 3 distinct non-creator buyers overall.
//   8. One 0.08 SOL tranche, capped at 1% of real reserve (never below 0.012 SOL,
//      so every round trip clears the 0.01 SOL guardrail with margin).
//
// Exits (checked every batch, exits first):
//   - TP1 +50% over cost basis: sell 50%; the remainder then stops out at breakeven.
//   - TP full +100% (a 2x): sell everything. The whale signal's edge is a 2x
//     within ~1,000 slots, so the hold is long (600 slots) and the trailing stop
//     is wide — tight exits strangle exactly the runs this entry selects for.
//   - Trailing stop: armed at +30%, exit on a 20% fall from the best net value.
//   - Hard stop -15% under cost basis.
//   - Creator sells while held: exit at once.
//   - Single non-creator sell >= 25% of real reserve: exit at once.
//   - Recent 10-slot net flow < -0.2 SOL: exit.
//   - Max hold 600 slots; no trade for 300 slots: exit.
//
// A pure function of the batches it is fed: no clock, no randomness, no I/O, no
// environment reads. All amounts are bigint lamports.

import { BPS, type BotState, type Batch, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Oldest age (slots since create) at which a first buy may still be decided. */
  maxAge: number;
  /** Lamports per coin (single tranche). */
  stakeLamports: number;
  /** Smallest single buy worth sending (clears the 0.01 SOL round-trip guardrail). */
  minBuyLamports: number;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys in the create slot: at most this (lamports). */
  maxDevBuy: number;
  /** Largest single non-creator buy that counts as a whale (lamports). */
  whaleSingleLamports: number;
  /** Cumulative non-creator buys that count as whale flow (lamports). */
  whaleTotalLamports: number;
  /** Distinct non-creator buyers needed for the cumulative-whale path. */
  whaleMinBuyers: number;
  /** Price now over the create price, as bps (10000 = flat): window. */
  minRunupBps: number;
  maxRunupBps: number;
  /** The recent-flow window (slots) and what it must show. */
  flowWindow: number;
  minFlowLamports: number;
  minRecentBuyers: number;
  /** Distinct non-creator buyers seen before entry, at least. */
  minBuyers: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: number;
  /** Largest single non-creator sell seen, as bps of the real SOL reserve before it, at most. */
  maxBigSellBps: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
  /** First take-profit: sell tp1PartBps of the position once it is worth tp1Bps over its cost. */
  tp1Bps: number;
  tp1PartBps: number;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Trailing stop: once up at least trailArmBps, exit on a fall of trailBps from the best value. */
  trailArmBps: number;
  trailBps: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Exit when the recent net flow falls below minus this many lamports. */
  exitFlowLamports: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when a single non-creator sell reaches this share (bps) of real reserve. */
  exitBigSellBps: number;
}

export const DEFAULT_PARAMS: Params = {
  maxAge: 8,
  stakeLamports: 80_000_000,
  minBuyLamports: 12_000_000,
  minRealSol: 1_200_000_000,
  maxRealSol: 60_000_000_000,
  maxDevBuy: 1_500_000_000,
  whaleSingleLamports: 6_000_000_000,
  whaleTotalLamports: 12_000_000_000,
  whaleMinBuyers: 5,
  minRunupBps: 11_200,
  maxRunupBps: 20_000,
  flowWindow: 10,
  minFlowLamports: 1_200_000_000,
  minRecentBuyers: 3,
  minBuyers: 3,
  maxSellRatioBps: 5_000,
  maxBigSellBps: 2_000,
  skipDevSold: true,
  buySlippageBps: 1_000,
  tp1Bps: 5_000,
  tp1PartBps: 5_000,
  tpBps: 10_000,
  slBps: 1_500,
  trailArmBps: 3_000,
  trailBps: 2_000,
  maxHold: 600,
  staleSlots: 300,
  exitFlowLamports: 200_000_000,
  exitOnDevSell: true,
  exitBigSellBps: 2_500,
};

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** The create-time reserves: the price run-up is measured against them. */
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  /** Largest single non-creator buy seen (lamports). */
  biggestBuy: bigint;
  /** Slot of the largest single non-creator buy. */
  bigBuySlot: number;
  /** Largest single non-creator sell, as bps of the real SOL reserve before it. */
  bigSellBps: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  /** Trades of the last flowWindow slots (older ones dropped as new ones come). */
  recent: Tick[];
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  tookTp1: boolean;
  devSoldAtOpen: boolean;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

/** Curve fees on a trade: protocol 95 bps + creator 30 bps. */
const FEE_BPS = 125n;

/** What selling `tokens` against (vq, vt) would pay after curve fees. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell in flight. */
  const selling = new Set<Pubkey>();
  const stake = BigInt(P.stakeLamports);
  const minBuy = BigInt(P.minBuyLamports);

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          trades: 0,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          biggestBuy: 0n,
          bigBuySlot: 0,
          bigSellBps: 0n,
          devSold: false,
          lastTradeSlot: e.slot,
          recent: [],
          done: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) {
            c.buyers.add(e.user);
            if (sol > c.biggestBuy) {
              c.biggestBuy = sol;
              c.bigBuySlot = e.slot;
            }
          }
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
          const rqBefore = BigInt(e.real_quote_reserves) + sol;
          if (rqBefore > 0n) {
            const bps = (sol * BPS) / rqBefore;
            if (bps > c.bigSellBps) c.bigSellBps = bps;
          }
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }
  }

  /** Net lamports bought minus sold and the distinct buyers, over the last flowWindow slots. */
  function flow(c: Coin, slot: number): { net: bigint; buyers: number } {
    const from = slot - P.flowWindow;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of c.recent) {
      if (t.isBuy) {
        net += t.sol;
        if (t.user !== c.creator) buyers.add(t.user);
      } else net -= t.sol;
    }
    return { net, buyers: buyers.size };
  }

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'buy') return true;
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'sell') return true;
    return false;
  }

  return {
    onBatch(state, batch) {
      readEvents(batch);
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          held.set(f.mint, {
            openedSlot: f.slot,
            txPaid: BigInt(f.tx_fee_lamports),
            best: 0n,
            tookTp1: false,
            devSoldAtOpen: coins.get(f.mint)?.devSold ?? false,
          });
        }
      }
      for (const mint of [...selling]) if (!hasPendingSell(state, mint)) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) held.delete(mint);
      }

      // Exits first.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, best: 0n, tookTp1: false, devSoldAtOpen: c?.devSold ?? false };
          held.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = false;
        if (basis > 0n) {
          if (!h.tookTp1 && value * BPS >= basis * (BPS + BigInt(P.tp1Bps))) {
            const part = (pos.token_amount * BigInt(P.tp1PartBps)) / BPS;
            if (part > 0n && part < pos.token_amount) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
              selling.add(mint);
              h.tookTp1 = true;
              h.best = 0n;
              continue;
            }
          }
          if (value * BPS >= basis * (BPS + BigInt(P.tpBps))) exit = true;
          // After TP1 the remainder stops out at breakeven; before it, at the hard stop.
          const sl = h.tookTp1 ? 0n : BigInt(P.slBps);
          if (value * BPS <= basis * (BPS - sl)) exit = true;
          if (h.best * BPS >= basis * (BPS + BigInt(P.trailArmBps)) && value * BPS <= h.best * (BPS - BigInt(P.trailBps))) exit = true;
        }
        if (state.slot - h.openedSlot >= P.maxHold) exit = true;
        if (c !== undefined) {
          if (P.exitOnDevSell && c.devSold && !h.devSoldAtOpen) exit = true;
          if (state.slot - c.lastTradeSlot >= P.staleSlots) exit = true;
          if (flow(c, state.slot).net < -BigInt(P.exitFlowLamports)) exit = true;
          if (c.bigSellBps >= BigInt(P.exitBigSellBps)) exit = true;
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // Entries: whale-confirmed fresh runners only.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let open = state.committedPositionCount();
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.complete) continue;
        const age = state.slot - c.createSlot;
        if (age > P.maxAge) {
          c.done = true;
          continue;
        }
        if (open >= state.hello.caps.max_open_positions) continue;
        if (hasPendingBuy(state, c.mint)) continue;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        // Creator filter: never buy after the creator sold, never buy a dev-heavy launch.
        if (P.skipDevSold && c.devSold) {
          c.done = true;
          continue;
        }
        if (c.devBuy > BigInt(P.maxDevBuy)) {
          c.done = true;
          continue;
        }
        // Reserve window.
        const rq = curve.real_quote_reserves;
        if (rq < BigInt(P.minRealSol) || rq > BigInt(P.maxRealSol)) continue;
        // Whale gate: one big wallet, or serious cumulative flow from several wallets.
        // A single-whale entry must be fresh: the big buy landed within the last 5 slots.
        const whaleSingle =
          c.biggestBuy >= BigInt(P.whaleSingleLamports) && state.slot - c.bigBuySlot <= 5;
        const whale =
          whaleSingle || (c.bought >= BigInt(P.whaleTotalLamports) && c.buyers.size >= P.whaleMinBuyers);
        if (!whale) continue;
        // Crowd gate: enough distinct buyers that this is not one wallet's cluster.
        if (c.buyers.size < P.minBuyers) continue;
        // Sell pressure gate.
        if (c.bought > 0n && c.soldByOthers * BPS > c.bought * BigInt(P.maxSellRatioBps)) continue;
        if (c.bigSellBps > BigInt(P.maxBigSellBps)) continue;
        // Momentum gate: already running up, but not a vertical chase.
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        if (vt <= 0n || c.vq0 <= 0n || c.vt0 <= 0n) continue;
        const runup = (vq * c.vt0 * BPS) / (vt * c.vq0);
        if (runup < BigInt(P.minRunupBps) || runup > BigInt(P.maxRunupBps)) continue;
        // Flow gate: the last 10 slots must still be net buying, from several wallets.
        const fl = flow(c, state.slot);
        if (fl.net < BigInt(P.minFlowLamports) || fl.buyers < P.minRecentBuyers) continue;
        // Size: one tranche, capped at 1% of real reserve, never below the guardrail floor.
        const maxBuy = state.maxBuyLamports(c.mint);
        const amount = stake < maxBuy ? stake : maxBuy;
        if (amount < minBuy) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
        free -= amount + tx;
        open += 1;
        c.done = true; // one entry per coin, win or lose
      }
      return orders;
    },
  };
}
