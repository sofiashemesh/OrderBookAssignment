import { useOrderBookSocket } from './hooks/useOrderBookSocket'
import MidPriceTicker from './components/MidPriceTicker'
import ImbalanceBar from './components/ImbalanceBar'
import OrderBookTable from './components/OrderBookTable'
import StatsPanel from './components/StatsPanel'

export default function App() {
  const { snapshot, isConnected } = useOrderBookSocket()

  if (!snapshot) {
    return (
      <div className="min-h-screen bg-gray-950 text-gray-100 flex items-center justify-center">
        <p className="text-lg tracking-wide text-gray-400">
          Connecting to Live Order Book Pipeline...
        </p>
      </div>
    )
  }

  return (
    <div className="min-h-screen flex flex-col bg-gray-950 text-gray-100">

      {/* ── Header — single row, live indicator left, REST stats right ──── */}
      {/*
        flex-shrink-0 prevents the header from collapsing under flex pressure.
        z-10 so the StatsPanel dropdown (absolute, top-full inside StatsPanel)
        floats above the content area below without clipping.
      */}
      <header className="relative z-10 flex-shrink-0 flex h-12 items-center justify-between border-b border-zinc-800 bg-gray-950 px-4">

        <div className="flex items-center gap-2">
          <span className={`h-2 w-2 rounded-full ${
            isConnected ? 'animate-pulse bg-green-500' : 'bg-red-500'
          }`} />
          <span className={`text-xs font-medium ${
            isConnected ? 'text-green-400' : 'text-red-400'
          }`}>
            {isConnected ? 'Live' : 'Disconnected'}
          </span>
        </div>

        {/* StatsPanel manages its own absolute dropdown — see StatsPanel.jsx */}
        <StatsPanel />

      </header>

      {/* ── Main — flex-1 fills remaining viewport height; never scrolls ── */}
      <main className="flex-1 overflow-hidden flex justify-center px-4 py-2">

        {/*
          w-fit: column sizes to the widest child (the two table cards, ~808px).
          h-full: column fills main's content height so flex-1 on the tables row works.
          Both children use align-self:stretch (flex-col default) so they match width.
        */}
        <div className="flex w-fit flex-col gap-2">

          {/* ── Combined card: Mid Price (left) | Imbalance bar (right) ── */}
          {/*
            flex-shrink-0: combined card keeps its natural height; tables row gets the rest.
            align-items:stretch (flex-col default) makes this card fill the 808px column width.
            Left half: MidPriceTicker sizes naturally; right half: flex-1 takes the rest.
          */}
          <div className="flex flex-shrink-0 rounded-lg border border-zinc-800 bg-zinc-900">
            <div className="flex items-center justify-center border-r border-zinc-800 px-6">
              <MidPriceTicker snapshot={snapshot} />
            </div>
            <div className="flex flex-1 items-center min-w-0">
              <ImbalanceBar
                imbalancePct={snapshot.stats.imbalancePct}
                askPct={snapshot.stats.askPct}
                bidVolume={snapshot.stats.bidVolume}
                askVolume={snapshot.stats.askVolume}
              />
            </div>
          </div>

          {/* ── Order book tables — flex-1 fills remaining height ───────── */}
          {/*
            flex-1 + min-h-0: grows to fill space left after the combined card.
            overflow-hidden: clips any internal overflow at the row level.
            Table body rows scroll internally if rows exceed available height.
          */}
          <div className="flex gap-2">
            <div className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2">
              <OrderBookTable rows={snapshot.bids} side="bids" />
            </div>
            <div className="rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2">
              <OrderBookTable rows={snapshot.asks} side="asks" />
            </div>
          </div>

        </div>
      </main>

    </div>
  )
}
