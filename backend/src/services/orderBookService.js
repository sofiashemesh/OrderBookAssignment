import { WebSocket } from 'ws';

// ─── Shared mutable state (ES module live bindings — importers always see latest) ───

export let latestStatsCache = null;
export let globalSequence = 0;

export let bidsMap = {};
export let asksMap = {};
export let top10Bids = [];
export let top10Asks = [];
export let isDirty = false;

// ─── Snapshot Handler ────────────────────────────────────────────────────────────────
// Called on every (re)connect. Wipes stale state and rebuilds from a full book image.

export function processSnapshot(message) {
  bidsMap = {};
  asksMap = {};

  // Keys cast to Number so snapshot entries ("62450.00") and subsequent delta
  // entries (62450) resolve to the same string key "62450" in the plain object,
  // preventing phantom duplicate price rows after the first delta cycle.
  for (const { price, amount } of message.buy) {
    bidsMap[Number(price)] = Number(amount);
  }
  for (const { price, amount } of message.sell) {
    asksMap[Number(price)] = Number(amount);
  }

  // One-time O(n) sort to seed the top-10 caches from the full map.
  top10Bids = Object.entries(bidsMap)
    .map(([p, a]) => ({ price: Number(p), amount: Number(a) }))
    .sort((a, b) => b.price - a.price)
    .slice(0, 10);

  top10Asks = Object.entries(asksMap)
    .map(([p, a]) => ({ price: Number(p), amount: Number(a) }))
    .sort((a, b) => a.price - b.price)
    .slice(0, 10);
  isDirty = true;
}

// ─── Delta Handler ───────────────────────────────────────────────────────────────────

export function processDelta(message) {
  const { side, price, amount } = message;
  const numPrice = Number(price);
  const numAmount = Number(amount);

  if (side === 'buy') {
    _applyDelta(bidsMap, 'bids', numPrice, numAmount);
  } else {
    _applyDelta(asksMap, 'asks', numPrice, numAmount);
  }
}

function _applyDelta(map, side, numPrice, numAmount) {
  const isBids = side === 'bids';

  if (numAmount === 0) {
    delete map[numPrice];

    // Deletion fallback: if the removed price was inside the cached top-10, the
    // cached slice is now stale and must be rebuilt. We accept an isolated O(n)
    // scan here because deletions hitting the top-10 are rare and must be correct.
    const cachedArray = isBids ? top10Bids : top10Asks;
    const wasInTop10 = cachedArray.some(r => r.price === numPrice);
    if (wasInTop10) {
      _rebuildTop10(map, isBids);
      isDirty = true;
    }
    // Price was outside the top-10 — no visible change, skip all work.
    return;
  }

  map[numPrice] = numAmount;

  // Lazy evaluation: only sort & push when the incoming price can affect the
  // visible top-10 slice. Prices outside the boundary are silently discarded,
  // protecting the Event Loop from unnecessary work on every delta.
  const cachedArray = isBids ? top10Bids : top10Asks;
  const withinBoundary = isBids
    ? (cachedArray.length < 10 || numPrice >= cachedArray[cachedArray.length - 1].price)
    : (cachedArray.length < 10 || numPrice <= cachedArray[cachedArray.length - 1].price);

  if (!withinBoundary) return;

  // Deduplicate, push, sort, enforce max-10.
  let updated = cachedArray.filter(r => r.price !== numPrice);
  updated.push({ price: numPrice, amount: numAmount });
  updated.sort(isBids ? (a, b) => b.price - a.price : (a, b) => a.price - b.price);
  updated = updated.slice(0, 10);

  if (isBids) {
    top10Bids = updated;
  } else {
    top10Asks = updated;
  }
  isDirty = true;
}

function _rebuildTop10(map, isBids) {
  const rebuilt = Object.entries(map)
    .map(([p, a]) => ({ price: Number(p), amount: Number(a) }))
    .sort(isBids ? (a, b) => b.price - a.price : (a, b) => a.price - b.price)
    .slice(0, 10);

  if (isBids) {
    top10Bids = rebuilt;
  } else {
    top10Asks = rebuilt;
  }
}

// ─── Broadcast Loop (100ms) ──────────────────────────────────────────────────────────
// Call once from server.js after wss is created.

export function initBroadcastLoop(wss) {
  setInterval(() => {
    if (!isDirty) return;
    if (top10Bids.length === 0 || top10Asks.length === 0) return;

    globalSequence++;

    const bestBid = top10Bids[0];
    const bestAsk = top10Asks[0];

    const spread    = parseFloat((bestAsk.price - bestBid.price).toFixed(2));
    const midPrice  = parseFloat(((bestBid.price + bestAsk.price) / 2).toFixed(2));
    const bidVolume = parseFloat(top10Bids.reduce((s, r) => s + r.amount, 0).toFixed(4));
    const askVolume = parseFloat(top10Asks.reduce((s, r) => s + r.amount, 0).toFixed(4));
    const imbalancePct = parseFloat(((bidVolume / (bidVolume + askVolume)) * 100).toFixed(2));

    const maxBidAmount = top10Bids.length ? Math.max(...top10Bids.map(r => r.amount)) : 1;
    const maxAskAmount = top10Asks.length ? Math.max(...top10Asks.map(r => r.amount)) : 1;

    // top10Bids / top10Asks are treated as immutable here — mapped into fresh
    // payload rows so UI-only fields (total, depthPct) never leak into the
    // in-memory cache and corrupt future boundary calculations.
    const payload = {
      seq: globalSequence,
      bids: top10Bids.map(r => ({
        price:    r.price,
        amount:   r.amount,
        total:    parseFloat((r.price * r.amount).toFixed(2)),
        depthPct: parseFloat(((r.amount / maxBidAmount) * 100).toFixed(2)),
      })),
      asks: top10Asks.map(r => ({
        price:    r.price,
        amount:   r.amount,
        total:    parseFloat((r.price * r.amount).toFixed(2)),
        depthPct: parseFloat(((r.amount / maxAskAmount) * 100).toFixed(2)),
      })),
      stats: { spread, midPrice, bidVolume, askVolume, imbalancePct, askPct: parseFloat((100 - imbalancePct).toFixed(2)) },
      timestamp: Date.now(),
    };

    latestStatsCache = payload;

    // Dead-socket guard: skip clients that are no longer in OPEN state to
    // prevent send() throwing on a half-closed connection and crashing the loop.
    wss.clients.forEach(client => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(JSON.stringify(payload));
      }
    });

    isDirty = false;
  }, 100);
}
