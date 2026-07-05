import { WebSocket } from 'ws';
import sortedBtreePkg from 'sorted-btree';

// sorted-btree ships as a CJS module that also sets `exports.__esModule =
// true` internally. Node's native ESM/CJS interop doesn't special-case that
// flag, so the default import resolves to the raw CJS module.exports object
// rather than the BTree class itself — the actual class is one level deeper,
// at `.default`. (Verified directly against the installed package; without
// this unwrap `new BTree(...)` throws "BTree is not a constructor".)
const BTree = sortedBtreePkg.default;

// ─── Shared mutable state (ES module live bindings — importers always see latest) ───

export let latestStatsCache = null;
export let globalSequence = 0;
export let isDirty = false;

// Numeric comparator — BTree keys stay real JS numbers (never coerced through
// string keys the way plain-object properties are), so lexicographic
// comparison bugs like "9" > "10" are structurally impossible here.
const numericComparator = (a, b) => a - b;

// let, not const — a rejected (crossed) snapshot must leave these exactly as
// they are, but an accepted one replaces them wholesale (see processSnapshot).
let bidsTree = new BTree(undefined, numericComparator);
let asksTree = new BTree(undefined, numericComparator);

// Live "price of the 10th-best level" per side. undefined while the book has
// fewer than 10 levels. Refreshed surgically by refreshBoundary() — see that
// function's comment for why this is never a once-per-tick snapshot.
let bidBoundaryPrice;
let askBoundaryPrice;

// ─── Boundary Helpers ────────────────────────────────────────────────────────────────

// Walks at most 10 nodes from the "best" end of the tree to read off the
// 10th-best price. Only called from the two call sites in _applyDelta / the
// snapshot handler, i.e. surgically, right after a delta is known to have
// actually changed top-10 membership — never on every incoming delta. Calling
// it unconditionally would still be bounded (O(log n + 10), never O(n)), but
// it would do real work on every deep-book delta for no observable benefit,
// so it's gated behind the visibility check instead.
function refreshBoundary(tree, isBids) {
  if (tree.size < 10) return undefined;
  const iterator = isBids ? tree.entriesReversed() : tree.entries();
  let boundary;
  let count = 0;
  for (const [price] of iterator) {
    boundary = price;
    count++;
    if (count === 10) break;
  }
  return boundary;
}

// Fewer than 10 total levels means there's no boundary yet — every existing
// price is trivially part of the visible top 10, so everything qualifies.
// The >= / <= (deliberately not > / <) matter: a quantity-only change at a
// price that sits EXACTLY on the current 10th-best level doesn't move any
// price into or out of the top 10, but it does change a number the UI is
// currently rendering for that row (amount/total/depthPct) — so it must
// still flip isDirty. Strict inequality would silently swallow that update.
function isVisible(price, boundary, isBids) {
  if (boundary === undefined) return true;
  return isBids ? price >= boundary : price <= boundary;
}

// ─── Snapshot Handler ────────────────────────────────────────────────────────────────
// Called on every (re)connect. Wipes stale state and rebuilds from a full book image.

export function processSnapshot(message) {
  // Validate into temporary trees first — bidsTree/asksTree are never
  // touched until we know the incoming snapshot is internally consistent.
  // A rejected snapshot must leave whatever state we already have (or lack
  // of it) completely untouched, so clearing the live trees happens only
  // after validation passes, never before.
  const tempBidsTree = new BTree(undefined, numericComparator);
  const tempAsksTree = new BTree(undefined, numericComparator);

  // Skip zero/negative amounts here too — INX UAT sandbox occasionally sends
  // these in the snapshot itself, and inserting them would seed the tree with
  // the same malformed levels the delta-side guard exists to keep out.
  //
  // Guard against malformed price data from upstream — NaN keys break
  // BTree's comparator total-order assumption and can silently corrupt the
  // tree's internal structure for all subsequent operations.
  for (const { price, amount } of message.buy) {
    if (Number(amount) <= 0) continue;
    if (isNaN(Number(price)) || Number(price) <= 0) continue;
    tempBidsTree.set(Number(price), Number(amount));
  }
  for (const { price, amount } of message.sell) {
    if (Number(amount) <= 0) continue;
    if (isNaN(Number(price)) || Number(price) <= 0) continue;
    tempAsksTree.set(Number(price), Number(amount));
  }

  // Crossed-book guard, layer 1 (snapshot-level). A snapshot claims to be
  // one atomic, internally consistent view of the whole book, so unlike a
  // single delta there's no "maybe it's just timing" excuse: if the best
  // bid already meets or exceeds the best ask, the snapshot is
  // self-contradictory and must be rejected outright rather than committed.
  // maxKey()/minKey() are undefined only when a side is empty, in which
  // case no crossing is possible.
  const tempBestBid = tempBidsTree.maxKey();
  const tempBestAsk = tempAsksTree.minKey();
  if (tempBestBid !== undefined && tempBestAsk !== undefined && tempBestBid >= tempBestAsk) {
    console.error(
      `[orderBook] Snapshot rejected — crossed book: bestBid ${tempBestBid} >= bestAsk ${tempBestAsk}. Keeping existing state.`
    );
    return;
  }

  bidsTree = tempBidsTree;
  asksTree = tempAsksTree;

  bidBoundaryPrice = refreshBoundary(bidsTree, true);
  askBoundaryPrice = refreshBoundary(asksTree, false);
  isDirty = true;
}

// ─── Delta Handler ───────────────────────────────────────────────────────────────────

export function processDelta(message) {
  const { side, price, amount } = message;
  const numPrice = Number(price);
  const numAmount = Number(amount);

  if (side === 'buy') {
    _applyDelta(bidsTree, true, numPrice, numAmount);
  } else {
    _applyDelta(asksTree, false, numPrice, numAmount);
  }
}

function _applyDelta(tree, isBids, numPrice, numAmount) {
  // Guard against malformed price data from upstream — NaN keys break
  // BTree's comparator total-order assumption and can silently corrupt the
  // tree's internal structure for all subsequent operations.
  if (isNaN(numPrice) || numPrice <= 0) return;

  // INX UAT sandbox occasionally sends negative amounts as a deletion signal
  // rather than 0 — guard against this to prevent crossed books and negative
  // spreads.
  if (numAmount < 0) {
    numAmount = 0;
  }

  if (numAmount === 0) {
    // Visibility MUST be captured before mutating the tree. tree.size and
    // tree contents after delete() describe the book AFTER this price is
    // already gone, which is the wrong state to judge a PRE-deletion event
    // against — e.g. a deletion that empties the tree down to 9 levels would
    // make isVisible() trivially true post-delete (boundary undefined) even
    // if the deleted price was actually deep outside the old top 10. Checking
    // first, against the boundary as it stood before this delta, avoids that
    // false positive.
    const boundary = isBids ? bidBoundaryPrice : askBoundaryPrice;
    const wasVisible = isVisible(numPrice, boundary, isBids);

    // delete() returns false when the price was never present in the tree
    // (e.g. a duplicate or late zero-amount delta for a level already
    // removed). That never touched the book, so it must not flip isDirty or
    // trigger a boundary refresh — this is the deletion false-positive guard.
    const existed = tree.delete(numPrice);
    if (!existed) return;

    if (wasVisible) {
      if (isBids) {
        bidBoundaryPrice = refreshBoundary(tree, true);
      } else {
        askBoundaryPrice = refreshBoundary(tree, false);
      }
      isDirty = true;
    }
    // Price was outside the visible top 10 — no visible change, skip all work.
    return;
  }

  tree.set(numPrice, numAmount);

  // Lazy evaluation: only refresh the boundary / flip isDirty when this price
  // can affect the visible top-10 slice. Deep-book prices are silently
  // discarded here, protecting both the Event Loop and the network from
  // needless broadcasts on invisible changes.
  const boundary = isBids ? bidBoundaryPrice : askBoundaryPrice;
  const visible = tree.size <= 10 || isVisible(numPrice, boundary, isBids);

  if (visible) {
    if (isBids) {
      bidBoundaryPrice = refreshBoundary(tree, true);
    } else {
      askBoundaryPrice = refreshBoundary(tree, false);
    }
    isDirty = true;
  }
}

// ─── Top-10 Extraction ───────────────────────────────────────────────────────────────
// Bounded walk (never more than 10 nodes) straight off the always-sorted tree.
// Because the tree never needs rebuilding, this replaces both the old
// incrementally-maintained cache array AND its O(n) deletion-fallback rebuild.

function _takeTop10(tree, isBids) {
  const iterator = isBids ? tree.entriesReversed() : tree.entries();
  const out = [];
  for (const [price, amount] of iterator) {
    out.push({ price, amount });
    if (out.length === 10) break;
  }
  return out;
}

// ─── Broadcast Loop (100ms) ──────────────────────────────────────────────────────────
// Call once from server.js after wss is created.

export function initBroadcastLoop(wss) {
  setInterval(() => {
    if (!isDirty) return;
    if (bidsTree.size === 0 || asksTree.size === 0) return;

    const top10Bids = _takeTop10(bidsTree, true);
    const top10Asks = _takeTop10(asksTree, false);

    const bestBid = top10Bids[0];
    const bestAsk = top10Asks[0];

    // Crossed-book guard, layer 2 (broadcast-level backstop). Layer 1
    // rejects an internally-crossed snapshot outright (see processSnapshot),
    // but deltas still apply to bidsTree/asksTree independently with no
    // cross-side check, so the two sides can still briefly disagree on
    // ordering. Skipping this one tick costs a single withheld broadcast;
    // clearing the trees instead would empty the book and, via the
    // size===0 guard above, silence broadcasts indefinitely until the next
    // reconnect snapshot happens to arrive. A withheld tick is always the
    // lesser harm.
    if (bestBid.price >= bestAsk.price) {
      console.warn(
        '[orderBook] Crossed book detected at broadcast: bestBid', bestBid.price,
        '>= bestAsk', bestAsk.price, '— skipping tick, keeping last known-good cache'
      );
      // isDirty deliberately stays true — the underlying state hasn't been
      // resolved, so the next tick must re-check rather than assume the
      // skip fixed anything.
      return;
    }

    globalSequence++;

    // bestBid.price < bestAsk.price is guaranteed by the check above, so
    // spread is now guaranteed non-negative.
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
