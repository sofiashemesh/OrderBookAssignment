import { useState } from 'react'

const STATS_URL = 'http://localhost:3001/api/orderbook/stats'

export default function StatsPanel() {
  const [status,    setStatus]    = useState('idle')
  const [data,      setData]      = useState(null)
  const [fetchedAt, setFetchedAt] = useState(null)

  async function fetchStats() {
    setStatus('loading')
    setData(null)
    setFetchedAt(null)
    try {
      const res = await fetch(STATS_URL)
      if (!res.ok) throw new Error(res.status)
      setData(await res.json())
      setFetchedAt(new Date())
      setStatus('done')
    } catch {
      setStatus('error')
    }
  }

  return (
    /*
      relative: establishes the positioning context so child dropdowns with
      `absolute top-full` anchor to the bottom of this pill wrapper, not the
      header. The pill sits inline in the header flex row; the card expands
      downward without any viewport clipping.
    */
    <div className="relative">

      <button
        onClick={fetchStats}
        disabled={status === 'loading'}
        className="flex items-center gap-1.5 rounded-full border border-gray-700 bg-gray-900/60
                   px-3 py-1 text-xs text-gray-400
                   hover:border-gray-600 hover:text-gray-200
                   disabled:cursor-not-allowed disabled:opacity-50
                   transition-colors duration-150"
      >
        <span aria-hidden="true">&#9670;</span>
        REST API Stats
        <span aria-hidden="true" className="text-gray-600">↻</span>
      </button>

      {status === 'loading' && (
        <div className="absolute right-0 top-full mt-2">
          <p className="animate-pulse text-xs text-gray-500">Fetching&hellip;</p>
        </div>
      )}

      {status === 'done' && data && (
        <div className="absolute right-0 top-full mt-2 z-20 rounded-lg border border-gray-800 bg-gray-900/80 px-4 py-2.5 text-xs shadow-lg">
          <button
            onClick={() => { setStatus('idle'); setData(null); setFetchedAt(null) }}
            aria-label="Close"
            className="absolute top-1.5 right-1.5 flex h-4 w-4 items-center justify-center
                       rounded text-gray-600 hover:text-gray-400 transition-colors duration-150"
          >
            ×
          </button>
          <p className="mb-1.5 text-gray-600 uppercase tracking-widest text-[10px]">REST snapshot</p>
          <div className="flex items-center justify-between gap-8">
            <span className="text-gray-500">Spread</span>
            <span className="numeric text-gray-200">
              {data.spread.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>
          <div className="mt-1 flex items-center justify-between gap-8">
            <span className="text-gray-500">Mid Price</span>
            <span className="numeric text-gray-200">
              {data.midPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>
          <p className="mt-2.5 text-[10px] text-gray-600">
            Fetched at {fetchedAt.toLocaleTimeString()}
          </p>
        </div>
      )}

      {status === 'error' && (
        <div className="absolute right-0 top-full mt-2">
          <p className="text-xs text-red-500/70">Request failed</p>
        </div>
      )}

    </div>
  )
}
