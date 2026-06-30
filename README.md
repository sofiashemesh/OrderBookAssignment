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

### Dual-Structure Pattern

Two data structures run in parallel for each side of the book:

- **`bidsMap` / `asksMap`** — plain JavaScript objects keyed by price (`Number`). Provide O(1) lookup, update, and deletion by price level.
- **`top10Bids` / `top10Asks`** — fixed-size sorted arrays (max length 10) that act as a pre-computed view of the best levels. `top10Bids` is sorted descending (index 0 = best bid); `top10Asks` is sorted ascending (index 0 = best ask).

This separation means the hot path for most deltas never touches sorting at all.

### Snapshot vs Delta Routing

On every (re)connection, the exchange sends a full order book snapshot followed by incremental delta messages. The client routes them to separate handlers:

- **Snapshot handler** — clears both maps completely, populates them from the full bid/ask arrays, then performs a one-time O(n) sort to seed the top-10 caches.
- **Delta handler** — all subsequent messages. Updates only the map entry for the affected price level and applies the optimised incremental update logic below.

Misrouting a snapshot through the delta path (or vice versa) would corrupt book state, so the distinction is enforced strictly.

### Lazy Evaluation Boundary Check

Before touching the sorted arrays, each delta is tested against a boundary condition:

- **Bids:** only process if `price >= top10Bids[9].price` (the current worst bid in the top 10).
- **Asks:** only process if `price <= top10Asks[9].price` (the current worst ask in the top 10).

Prices outside this boundary are discarded immediately with zero extra computation. In a live high-frequency feed the vast majority of deltas fail this check, so the Event Loop is protected from constant sorting overhead.

### Incremental Update (When Boundary Passes)

If the boundary check passes:
1. Remove any existing entry for this price from the cached array (deduplication).
2. Push the new `{ price, amount }` entry.
3. Sort in the correct direction.
4. Slice to a maximum of 10 entries.
5. Set `isDirty = true`.

All price and amount values are explicitly cast to `Number` throughout to prevent lexicographic comparison bugs (e.g. `"9" > "10" === true`).

### Deletion Fallback

When `amount === 0` the price level is deleted from the map. Two cases:

- **Price was not in the top-10 cache** — no visible change, return immediately.
- **Price was in the top-10 cache** — the cache is now stale. Fall back to a one-time O(n) full scan of the underlying map, rebuild and re-sort the top-10 array from scratch. This is the only place an O(n) scan runs after the initial snapshot, and it only triggers on the rare event that a deletion lands inside the visible window.

### Throttled Broadcast Loop

A `setInterval` loop runs every **100ms**. On each tick:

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
