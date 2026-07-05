# BTC/USD Live Order Book

Real-time order book aggregator for BTC/USD using the INX WebSocket API. The backend maintains an efficient in-memory order book and broadcasts throttled updates to a React frontend over WebSocket.

---

## How to Run

**Prerequisites:** Node.js v18 or later.

### Backend

```bash
cd backend
npm install
```

Copy `.env.example` to `.env` and fill in your INX credentials.

```env
PORT=3001
INX_REST_URL=https://gw-client-api-rest.uat.inx.co
INX_WS_URL=wss://gw-client-api-ws.uat.inx.co
INX_API_KEY=your_api_key_here
# INX_API_SECRET must be wrapped in double quotes — dotenv requires this for
# multiline values, otherwise it stops reading at the first newline and the
# RSA key is truncated, causing a signing error at startup.
INX_API_SECRET="-----BEGIN PRIVATE KEY-----
...your key here...
-----END PRIVATE KEY-----"
```

```bash
npm run dev
```

### Frontend

```bash
cd frontend
npm install
npm run dev
```

### Access

| Service | URL |
|---------|-----|
| Order Book UI | http://localhost:5173 |
| REST Stats API | http://localhost:3001/api/orderbook/stats |

---

## How WebSocket Delta Updates Are Handled

### BTree-Backed Primary Store

The primary store for each side of the book is a **BTree** instance (`bidsTree` / `asksTree`) from the [`sorted-btree`](https://www.npmjs.com/package/sorted-btree) package — JavaScript has no native sorted map, so this is the closest equivalent to Java's `TreeMap` or C++'s `std::map`. Both trees use a plain numeric comparator and stay automatically sorted after every insert or delete, in O(log n), with no separate rebuild step. This replaces the earlier design's plain `bidsMap` / `asksMap` JavaScript objects.

Because the tree is always sorted, "give me the top 10" is never an O(n) operation — it's a bounded walk from one end, described below.

### Boundary Scalars — the O(1) Gate on the Hot Path

Two scalar numbers, `bidBoundaryPrice` and `askBoundaryPrice`, hold the current 10th-best price on each side (`undefined` while a side has fewer than 10 levels). They are the single comparison that decides, per delta, whether any further work is needed:

- **Bids:** a price is visible if `price >= bidBoundaryPrice`.
- **Asks:** a price is visible if `price <= askBoundaryPrice`.

These scalars are **not** recomputed on a timer — they're refreshed surgically, only at the exact moment a delta is found to have actually changed top-10 membership (see below). Between those moments they're just read, giving each delta an O(1) visibility check instead of touching the tree or any array.

### Snapshot vs Delta Routing

On every (re)connection, the exchange sends a full order book snapshot followed by incremental delta messages, routed to separate handlers:

- **Snapshot handler** — clears both trees completely, then repopulates them from the full bid/ask arrays, skipping any entry with a non-positive amount or a `NaN`/non-positive price (see *Malformed Data Guards* below). Both boundary scalars are then refreshed once from the freshly built trees.
- **Delta handler** — all subsequent messages, processed through the hot path below.

Misrouting a snapshot through the delta path (or vice versa) would corrupt book state, so the distinction is enforced strictly.

### Delta Processing Hot Path

**Deletion** (`amount === 0`, or normalized from a negative amount — see *Malformed Data Guards*):
1. Visibility is checked **before** calling `tree.delete()` — checking after would judge a pre-deletion event against post-deletion tree size/contents, producing false positives.
2. `tree.delete()` is called and its boolean return value captured.
3. If it returns `false` (the price never existed — e.g. a duplicate or late delete), return immediately. This is the deletion false-positive guard: a no-op delete must never flip `isDirty` or trigger a boundary refresh.
4. If the deleted price *was* visible, refresh the boundary scalar for that side from the tree and set `isDirty = true`.

**Insert / update** (positive amount):
1. `tree.set(price, amount)` runs first.
2. Visibility is then checked via the O(1) boundary-scalar comparison (or trivially `true` if the side still has 10 or fewer total levels).
3. If visible, refresh the boundary scalar and set `isDirty = true`.
4. If not visible, the tree has still been updated correctly — deep-book changes are always reflected in the tree — but nothing wakes the broadcaster.

All price and amount values are explicitly cast to `Number` throughout to prevent lexicographic comparison bugs (e.g. `"9" > "10" === true`).

### No O(n) Rebuild, Ever

The old design's deletion fallback — a full O(n) scan and re-sort of the entire book whenever a deletion landed inside the visible top 10 — no longer exists in any form. Because the BTree is always sorted, there is nothing to rebuild: the tree is already correct after every single insert/delete, and the top 10 is simply read off one end of it.

### Top-10 Extraction

`top10Bids` and `top10Asks` are no longer persistent state. Each broadcast tick (only when `isDirty` is true), they're derived fresh via a bounded walk of at most 10 nodes: `entriesReversed()` for bids (best-first descending), `entries()` for asks (best-first ascending). This walk is O(log n + 10), never O(n), and is thrown away after each tick rather than cached.

### Malformed Data Guards

The INX UAT sandbox occasionally sends malformed data that the handlers guard against explicitly:

- **Negative or zero amounts** are treated identically to a deletion — they remove the price level from the tree rather than storing a nonsensical quantity.
- **`NaN` or non-positive prices** are rejected entirely, in both the snapshot handler and the delta hot path, before ever reaching the tree. A `NaN` key would break the BTree comparator's total-order assumption and could silently corrupt the tree's internal structure for all subsequent operations — far worse than the isolated bad key a plain object would have tolerated.

**Known limitation:** these guards eliminate the specific anomalies observed from the sandbox feed, but spread is not *unconditionally* guaranteed positive — a genuinely crossed book from some other synthetic sandbox scenario is still possible. A further production-hardening step would reject any snapshot or delta that would leave `bestBid.price >= bestAsk.price`.

### Throttled Broadcast Loop

A `setInterval` loop runs every **100ms** — unchanged from the original design:

1. If `isDirty === false`, exit immediately — no work, no network traffic.
2. If `isDirty === true`, compute live stats (spread, mid price, volumes, imbalance, depth percentages), assemble the full payload, write it to `latestStatsCache`, broadcast to all connected WebSocket clients, and reset `isDirty = false`.

This decouples ingestion rate from broadcast rate. The exchange may send hundreds of deltas per second; clients always receive a clean 10 Hz stream regardless.

---

## How UI Performance Is Optimised

### Dumb Client Pattern

All mathematical work — spread, mid price, volume aggregation, imbalance percentage, depth bar percentages — is computed on the backend before serialisation. The frontend receives a ready-to-render payload and does zero calculations or sorting in the render path.

### Single State Update

The entire payload is held in a single `useState` hook. Every WebSocket message replaces the whole snapshot object at once. This produces one React reconciliation pass per broadcast tick rather than cascading per-cell updates.

### `React.memo` with Custom Comparator

Each table row is wrapped in `React.memo` with a strict four-field comparator:

```js
(prev, next) =>
  prev.price    === next.price    &&
  prev.amount   === next.amount   &&
  prev.total    === next.total    &&
  prev.depthPct === next.depthPct
```

Rows whose data has not changed are skipped entirely by React's reconciler.

### Mid Price Direction Flash

The previous mid price is stored in a `useRef` (`prevMidPriceRef`) so it persists across renders without triggering re-renders itself. Direction (`'up'` / `'down'` / `'same'`) is derived by comparing the incoming value against `prevMidPriceRef.current` during render, then the ref is updated inside a `useEffect` listening to `[stats.midPrice]`. Updating the ref directly in the render body would cause stale reads on fast consecutive ticks; the `useEffect` ensures the update happens after the render is committed.

### Anti-Flicker Layout

Two CSS rules eliminate number jitter under high-frequency updates:

- **`font-variant-numeric: tabular-nums`** — all digits occupy identical widths so decimal points stay vertically aligned as values change.
- **Fixed column widths** on all table columns prevent layout reflow when number lengths vary (e.g. `0.5` vs `12.3456`).

All numeric columns are right-aligned so decimal points always line up visually.
