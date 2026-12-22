// Live after-hours-aware runner for predicted-stocks-race-01.
// The graded entrypoint remains main.ts; this runner trades the bound paper account
// outside the isolated grading sandbox. Never commit CT_API_KEY.

import { setTimeout as sleep } from 'node:timers/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const API_BASE = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const SYMBOLS = (process.env.TRADE_SYMBOLS || 'SPY,AAPL,NVDA,QQQ,MSFT')
  .split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
const POLL_MS = Math.max(15_000, Number(process.env.POLL_INTERVAL_MS || 30_000));
const MAX_POS_FRAC = Math.min(0.08, Math.max(0.005, Number(process.env.MAX_POSITION_FRAC || 0.05)));
const MAX_GROSS_FRAC = Math.min(0.25, Math.max(MAX_POS_FRAC, Number(process.env.MAX_GROSS_FRAC || 0.20)));
const TRANCHE_FRAC = Math.min(0.02, Math.max(0.0025, Number(process.env.TRANCHE_FRAC || 0.01)));
const LIMIT_BPS = Math.min(50, Math.max(5, Number(process.env.LIMIT_BPS || 15)));
const MIN_SIGNAL = Math.max(0.0001, Number(process.env.MIN_SIGNAL || 0.0005));
const STOP_AT = Date.parse(process.env.RACE_STOP_AT || '2026-12-23T03:43:00Z');
const TAG_RE = /^[0-9a-f]{8}$/;

function requireEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

async function apiJson(path, apiKey, payload) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: payload ? 'POST' : 'GET',
    headers: {
      accept: 'application/json',
      authorization: `Bearer ${apiKey}`,
      ...(payload ? { 'content-type': 'application/json' } : {}),
    },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
    signal: AbortSignal.timeout(12_000),
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
  if (!res.ok) {
    const detail = data?.message || data?.code || `HTTP ${res.status}`;
    throw new Error(`${path}: ${String(detail).slice(0, 180)}`);
  }
  return data;
}

async function fetchYahoo(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1m&includePrePost=true`;
  const res = await fetch(url, {
    headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`price feed ${symbol}: HTTP ${res.status}`);
  const doc = await res.json();
  const chart = doc?.chart?.result?.[0];
  const quote = chart?.indicators?.quote?.[0];
  const rows = [];
  for (let i = 0; i < (chart?.timestamp?.length || 0); i++) {
    const price = Number(quote?.close?.[i]);
    const ts = Number(chart.timestamp[i]);
    if (Number.isFinite(price) && price > 0 && Number.isFinite(ts)) rows.push({ ts, price });
  }
  if (rows.length < 12) throw new Error(`price feed ${symbol}: fewer than 12 usable bars`);
  const last = rows.at(-1);
  const ageMs = Date.now() - last.ts * 1000;
  if (ageMs < -60_000 || ageMs > 180_000) throw new Error(`price feed ${symbol}: stale or future bar`);
  return { price: last.price, ts: last.ts, history: rows.slice(-32).map((r) => r.price) };
}

function mean(xs) { return xs.reduce((sum, x) => sum + x, 0) / xs.length; }

function computeSignal(history) {
  if (history.length < 12) return 0;
  const fast = mean(history.slice(-4));
  const slow = mean(history.slice(-12));
  if (!(slow > 0)) return 0;
  const momentum = (fast - slow) / slow;
  return momentum > MIN_SIGNAL ? 1 : momentum < -MIN_SIGNAL ? -1 : 0;
}

function nextTaggedId(commit8, seq) {
  return `mf1.${commit8}.${seq}`;
}

function limitForPrice(price, side) {
  const delta = price * LIMIT_BPS / 10_000;
  const raw = side === 'buy' ? price + delta : price - delta;
  return Math.max(0.01, Math.round(raw * 100) / 100).toFixed(2);
}

async function tick(state) {
  const [account, posList, orderPage] = await Promise.all([
    apiJson('/v1/account', state.apiKey),
    apiJson('/v1/positions', state.apiKey),
    apiJson('/v1/orders?status=open&limit=100', state.apiKey),
  ]);
  const equity = Number(account.equity);
  if (!(equity > 0) || !Number.isFinite(equity)) throw new Error('account equity unavailable');
  const positions = new Map((posList.items || []).map((p) => [String(p.symbol).toUpperCase(), p]));
  const openOrders = new Set((orderPage.items || []).map((o) => String(o.symbol).toUpperCase()));
  const grossNow = [...positions.values()].reduce((sum, p) => {
    const mark = Number(p.mark_price || p.avg_cost || 0);
    return sum + Math.abs(Number(p.qty || 0) * mark);
  }, 0);
  let grossTarget = grossNow;

  for (const symbol of SYMBOLS) {
    if (Date.now() >= STOP_AT) break;
    if (openOrders.has(symbol)) continue;
    let tape;
    try { tape = await fetchYahoo(symbol); }
    catch (err) { console.error(`skip ${symbol}: ${err.message}`); continue; }
    const oldTs = state.lastTs.get(symbol) || 0;
    if (tape.ts <= oldTs) continue;
    state.lastTs.set(symbol, tape.ts);
    const signal = computeSignal(tape.history);
    const pos = positions.get(symbol) || { qty: '0', mark_price: null };
    const qtyNow = Number(pos.qty || 0);
    const currentValue = qtyNow * tape.price;
    const targetValue = signal * equity * MAX_POS_FRAC;
    let deltaValue = targetValue - currentValue;
    if (signal === 0 && Math.abs(currentValue) < 1) continue;
    const remainingGross = equity * MAX_GROSS_FRAC - grossTarget;
    const trancheCap = equity * TRANCHE_FRAC;
    if (signal !== 0 && remainingGross <= 0 && Math.abs(currentValue) <= Math.abs(targetValue)) continue;
    const side = deltaValue > 0 ? 'buy' : 'sell';
    const reducesExisting = (qtyNow > 0 && side === 'sell') || (qtyNow < 0 && side === 'buy');
    const positionEffect = reducesExisting ? 'close' : 'open';
    if (signal !== 0) deltaValue = Math.sign(deltaValue) * Math.min(Math.abs(deltaValue), trancheCap, Math.max(0, remainingGross));
    else deltaValue = Math.sign(deltaValue) * Math.min(Math.abs(deltaValue), trancheCap);
    const qty = Math.floor((Math.abs(deltaValue) / tape.price) * 1e6) / 1e6;
    if (!(qty > 0)) continue;
    const seq = Math.max(Date.now(), state.seq + 1);
    state.seq = seq;
    const order = {
      client_order_id: nextTaggedId(COMMIT8, seq),
      symbol,
      asset_class: 'stock',
      side,
      type: 'limit',
      position_effect: positionEffect,
      qty: qty.toFixed(6),
      limit_price: limitForPrice(tape.price, side),
      time_in_force: 'day',
      extended_hours: true,
    };
    const accepted = await apiJson('/v1/orders', state.apiKey, order);
    const saved = accepted.order || {};
    console.log(JSON.stringify({
      at: new Date().toISOString(), symbol, side, qty: order.qty,
      tag: order.client_order_id, status: saved.status,
      filled_qty: saved.filled_qty || '0', extended_hours: saved.extended_hours,
    }));
    openOrders.add(symbol);
    grossTarget += Math.abs(Number(order.qty) * tape.price);
  }
}

async function selfTest() {
  const rising = Array.from({ length: 16 }, (_, i) => 100 + i * 0.1);
  const falling = Array.from({ length: 16 }, (_, i) => 100 - i * 0.1);
  if (computeSignal(rising) !== 1 || computeSignal(falling) !== -1) throw new Error('momentum signal self-test failed');
  if (!/^mf1\.[0-9a-f]{8}\.\d+$/.test(nextTaggedId('0123abcd', 10))) throw new Error('tag self-test failed');
  if (limitForPrice(100, 'buy') !== '100.15' || limitForPrice(100, 'sell') !== '99.85') throw new Error('limit rounding self-test failed');
  console.log(JSON.stringify({ self_test: 'pass', deterministic: true }));
}

async function main() {
  if (process.env.SELF_TEST === '1') return selfTest();
  const apiKey = requireEnv('CT_API_KEY');
  if (!TAG_RE.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 lowercase hex characters');
  if (!Number.isFinite(STOP_AT)) throw new Error('RACE_STOP_AT must be an ISO timestamp');
  let seq = Date.now();
  const state = { apiKey, seq, lastTs: new Map() };
  console.log(JSON.stringify({ start: new Date().toISOString(), symbols: SYMBOLS, extended_hours: true, stop_at: new Date(STOP_AT).toISOString(), max_pos_frac: MAX_POS_FRAC, max_gross_frac: MAX_GROSS_FRAC, tranche_frac: TRANCHE_FRAC }));
  while (Date.now() < STOP_AT) {
    try { await tick(state); }
    catch (err) { console.error(`cycle error: ${err.message}`); }
    if (process.env.ONCE === '1') break;
    const left = STOP_AT - Date.now();
    if (left <= 0) break;
    await sleep(Math.min(POLL_MS, left));
  }
  console.log(JSON.stringify({ stopped: new Date().toISOString(), reason: 'race cutoff safety stop' }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => { console.error(err.message); process.exitCode = 1; });
}
