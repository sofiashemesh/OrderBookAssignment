export default function ImbalanceBar({ imbalancePct, askPct, bidVolume, askVolume }) {

  return (
    <div className="w-full flex flex-col items-center gap-1 px-6 py-3">
      <span className="text-xs uppercase tracking-widest text-gray-500">
        Market Depth Imbalance
      </span>

      {/* Volume labels sit above the bar, aligned to each side */}
      <div className="flex w-full max-w-2xl justify-between text-xs numeric mb-1">
        <span className="text-green-400">Bid {bidVolume.toFixed(4)}</span>
        <span className="text-red-400">Ask {askVolume.toFixed(4)}</span>
      </div>

      {/* Split progress bar */}
      <div className="flex w-full max-w-2xl h-3 rounded overflow-hidden">
        <div
          className="bg-green-500 transition-[width] duration-100"
          style={{ width: `${imbalancePct}%` }}
        />
        <div
          className="bg-red-500 transition-[width] duration-100"
          style={{ width: `${askPct}%` }}
        />
      </div>

      {/* Percentage labels sit below the bar */}
      <div className="flex w-full max-w-2xl justify-between text-xs numeric mt-1">
        <span className="text-green-500">{imbalancePct}%</span>
        <span className="text-red-500">{askPct}%</span>
      </div>
    </div>
  )
}
