import { useRef, useEffect } from 'react'

export default function MidPriceTicker({ snapshot }) {
  const midPrice = snapshot.stats.midPrice

  // useRef stores the previous price without triggering a re-render when mutated.
  // Initialized to midPrice so the very first render is always direction 'same'.
  const prevMidPriceRef = useRef(midPrice)

  // Direction is derived in the render body so it is always in sync with the
  // current render's midPrice vs the ref value from the previous render.
  let direction = 'same'
  if      (midPrice > prevMidPriceRef.current) direction = 'up'
  else if (midPrice < prevMidPriceRef.current) direction = 'down'

  // CRITICAL RACE CONDITION FIX: the ref is updated strictly inside useEffect,
  // which runs after the browser has painted the current frame. Mutating the ref
  // inside the render body would overwrite it before the comparison above can
  // read the previous value, producing a direction of 'same' on every tick.
  useEffect(() => {
    prevMidPriceRef.current = midPrice
  }, [midPrice])

  const colorClass =
    direction === 'up'   ? 'animate-pulse text-green-500' :
    direction === 'down' ? 'animate-pulse text-red-500'   :
                           'text-gray-100'

  return (
    <div className="flex flex-col items-center pt-3 pb-2">
      <span className="text-xs uppercase tracking-widest text-gray-500 mb-1">
        BTC / USD &mdash; Mid Price
      </span>

      {/*
        key={midPrice} forces a DOM remount every time the price changes,
        restarting the CSS animation from frame 0 even when direction stays
        the same (e.g. two consecutive 'up' ticks without going through 'same').
      */}
      <span
        key={midPrice}
        className={`mid-price-value text-3xl font-bold numeric ${colorClass}`}
      >
        {midPrice.toLocaleString('en-US', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })}
      </span>
    </div>
  )
}
