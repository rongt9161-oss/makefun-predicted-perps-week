// Steady Basis live bot for predicted-perps-week-01.
// Low-leverage diversified perp exposure (BTC/ETH/SOL-PERP.HYPERLIQUID,
// ~18% of equity total notional, each leg <=15%), small scheduled clips for
// the fill gate, hard stops, flatten before the window closes.
// MPPM(gamma=10) penalizes variance steeply: no lottery leverage.
// Env: CT_API_KEY, RACE_COMMIT8 required; BOT_STATE/BOT_LOG optional.
// State file guards against duplicate entry after a restart.
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';

const BASE = 'https://api.predicted.gg';
const KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
if (!KEY || !/^[0-9a-f]{8}$/.test(COMMIT8)) { console.error('missing CT_API_KEY/RACE_COMMIT8'); process.exit(1); }

const LEGS = [
  { symbol: 'BTC-PERP.HYPERLIQUID', spot: 'BTC-USD', frac: 0.08 },
  { symbol: 'ETH-PERP.HYPERLIQUID', spot: 'ETH-USD', frac: 0.06 },
  { symbol: 'SOL-PERP.HYPERLIQUID', spot: 'SOL-USD', frac: 0.04 },
];
const CLOSE_MS = Date.parse('2027-01-02T23:48:00Z');
const FLATTEN_MS = Date.parse('2027-01-02T23:00:00Z');
const STATE_FILE = process.env.BOT_STATE || '/home/hatch/.predicted/week/perps-state.json';
const LOG_FILE = process.env.BOT_LOG || '/home/hatch/.predicted/week/perps-bot.log';

let state;
try { state = JSON.parse(readFileSync(STATE_FILE, 'utf8')); }
catch { state = { seq: 0, entered: false, entryPrice: {}, startEquity: null, stopped: false, flattened: false, fills: 0, clips: 0, lastClip: 0 }; }
const save = () => writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), { mode: 0o600 });
const log = (m) => { const line = `[${new Date().toISOString()}] ${m}`; console.log(line); appendFileSync(LOG_FILE, line + '\n'); };

async function api(path, init = {}) {
  const res = await fetch(BASE + path, {
    ...init,
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${KEY}` },
  });
  const text = await res.text();
  let doc; try { doc = JSON.parse(text); } catch { doc = { raw: text.slice(0, 300) }; }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${JSON.stringify(doc).slice(0, 300)}`);
  return doc;
}

async function price(spot) {
  const res = await fetch(`https://api.exchange.coinbase.com/products/${spot}/ticker`, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`coinbase ${spot} HTTP ${res.status}`);
  const p = Number((await res.json()).price);
  if (!(p > 0)) throw new Error(`bad price ${spot}`);
  return p;
}

async function equityAndPositions() {
  const [acct, pos] = await Promise.all([api('/v1/account'), api('/v1/positions')]);
  const equity = Number(acct.equity ?? acct.cash ?? 0); // top-level, whole account
  const positions = new Map();
  for (const p of pos.items ?? pos.positions ?? []) {
    positions.set(String(p.symbol), { qty: Number(p.qty ?? 0) });
  }
  return { equity, positions };
}

async function order(symbol, side, fields) {
  state.seq += 1;
  const id = `mf1.${COMMIT8}.${state.seq}`;
  const body = { client_order_id: id, symbol, asset_class: 'crypto', side, type: 'market', time_in_force: 'gtc', ...fields };
  const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  const st = accepted.order?.status ?? 'accepted';
  if (Number(accepted.order?.filled_qty ?? 0) > 0 || st === 'filled') state.fills += 1;
  log(`order ${id} ${side} ${symbol} ${JSON.stringify(fields)} status=${st} filled_qty=${accepted.order?.filled_qty ?? '?'}`);
  save();
  return accepted;
}

async function flatten(positions, why) {
  for (const leg of LEGS) {
    const pos = positions.get(leg.symbol);
    if (pos && pos.qty > 0) {
      try { await order(leg.symbol, 'sell', { qty: String(pos.qty) }); }
      catch (e) { log(`flatten ${leg.symbol} failed: ${e.message}`); }
    }
  }
  state.flattened = true; save();
  log(`flattened (${why}) fills=${state.fills}`);
}

async function tick() {
  const now = Date.now();
  const { equity, positions } = await equityAndPositions();
  if (state.startEquity == null) { state.startEquity = equity; save(); log(`start equity ${equity}`); }
  const pnlFrac = equity / state.startEquity - 1;
  log(`tick equity=${equity.toFixed(2)} pnl=${(pnlFrac * 100).toFixed(3)}% fills=${state.fills} pos=${LEGS.map((l) => `${l.symbol}:${positions.get(l.symbol)?.qty ?? 0}`).join(' ')}`);
  if (state.flattened || state.stopped) return;
  if (now >= FLATTEN_MS) { await flatten(positions, 'pre-close'); return; }
  if (pnlFrac <= -0.01) { state.stopped = true; save(); await flatten(positions, 'portfolio stop -1%'); return; }

  const prices = {};
  for (const leg of LEGS) prices[leg.symbol] = await price(leg.spot);

  if (!state.entered) {
    for (const leg of LEGS) {
      await order(leg.symbol, 'buy', { notional: String(Math.floor(equity * leg.frac)) });
      state.entryPrice[leg.symbol] = prices[leg.symbol];
    }
    state.entered = true; state.lastClip = now; save();
    log('entry complete');
    return;
  }

  for (const leg of LEGS) {
    const pos = positions.get(leg.symbol);
    const entry = state.entryPrice[leg.symbol];
    if (!pos || pos.qty <= 0 || !entry) continue;
    const move = prices[leg.symbol] / entry - 1;
    if (move <= -0.03) {
      await order(leg.symbol, 'sell', { qty: String(pos.qty) });
      delete state.entryPrice[leg.symbol]; save();
      log(`leg stop ${leg.symbol} move=${(move * 100).toFixed(2)}%`);
    } else if (move >= 0.04) {
      await order(leg.symbol, 'sell', { qty: String(pos.qty / 2) });
      state.entryPrice[leg.symbol] = prices[leg.symbol]; save();
      log(`leg take-profit trim ${leg.symbol} move=${(move * 100).toFixed(2)}%`);
    }
  }

  if (now - state.lastClip >= 6 * 60 * 60 * 1000 && state.clips < 20) {
    const clip = 100;
    const btc = LEGS[0];
    const pos = positions.get(btc.symbol);
    if (state.clips % 2 === 1 && pos && pos.qty * prices[btc.symbol] > clip * 3) {
      await order(btc.symbol, 'sell', { qty: (clip / prices[btc.symbol]).toFixed(6) });
    } else {
      await order(btc.symbol, 'buy', { notional: String(clip) });
    }
    state.clips += 1; state.lastClip = now; save();
    log(`clip ${state.clips}/20`);
  }
}

log(`bot start commit8=${COMMIT8}`);
while (Date.now() < CLOSE_MS + 5 * 60 * 1000) {
  try { await tick(); } catch (e) { log(`tick error: ${e.message}`); }
  if (state.flattened && Date.now() > FLATTEN_MS) break;
  await new Promise((r) => setTimeout(r, 60 * 1000));
}
log(`bot exit fills=${state.fills} seq=${state.seq}`);
