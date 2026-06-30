import React from 'react'

// Custom comparator covers all four data fields that can change per tick.
// Excludes `side` because it is constant for the lifetime of a given table instance.
const rowAreEqual = (prev, next) =>
  prev.price    === next.price    &&
  prev.amount   === next.amount   &&
  prev.total    === next.total    &&
  prev.depthPct === next.depthPct

const OrderBookRow = React.memo(function OrderBookRow({ price, amount, total, depthPct, side }) {
  const isBids     = side === 'bids'
  const barColor   = isBids ? 'bg-green-500/15' : 'bg-red-500/20'
  const priceColor = isBids ? 'text-green-400'  : 'text-red-400'

  return (
    <div className="relative flex items-center h-7 text-sm">
      {/*
        Depth bar: absolutely positioned so it renders behind the cell text.
        Width comes from the backend's pre-calculated depthPct
        (amount / maxSideAmount * 100), so we never sort or iterate here.
      */}
      <div
        className={`absolute inset-y-0 left-0 ${barColor}`}
        style={{ width: `${depthPct}%` }}
        aria-hidden="true"
      />

      {/* Price — tinted per side, right-aligned, fixed width */}
      <div className={`relative numeric text-right w-32 pr-3 ${priceColor}`}>
        {price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
      </div>

      {/* Amount — 4 dp to honour crypto precision */}
      <div className="relative numeric text-right w-28 pr-3 text-gray-300">
        {amount.toFixed(4)}
      </div>

      {/* Total (price × amount) — 2 dp, comma-separated for large values */}
      <div className="relative numeric text-right w-32 pr-3 text-gray-300">
        {total.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
      </div>
    </div>
  )
}, rowAreEqual)

export default function OrderBookTable({ rows, side }) {
  const isBids      = side === 'bids'
  const headerColor = isBids ? 'text-green-500' : 'text-red-500'
  const title       = isBids ? 'Bids'           : 'Asks'

  return (
    <div className="flex flex-col">
      <div className={`text-sm font-semibold mb-2 ${headerColor}`}>{title}</div>

      {/* Column headers — fixed widths mirror the data rows below */}
      <div className="flex items-center h-7 text-xs text-gray-500 border-b border-gray-800 mb-1">
        <div className="text-right w-32 pr-3">Price</div>
        <div className="text-right w-28 pr-3">Amount</div>
        <div className="text-right w-32 pr-3">Total</div>
      </div>

      {rows.map(row => (
        <OrderBookRow
          key={row.price}
          price={row.price}
          amount={row.amount}
          total={row.total}
          depthPct={row.depthPct}
          side={side}
        />
      ))}
    </div>
  )
}
