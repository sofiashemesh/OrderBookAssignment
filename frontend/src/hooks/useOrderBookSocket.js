import { useState, useRef, useEffect } from 'react'

const WS_URL = 'ws://localhost:3001'
const BASE_DELAY = 1000   // 1s initial backoff
const MAX_DELAY  = 30000  // 30s cap

export function useOrderBookSocket() {
  const [snapshot,    setSnapshot]    = useState(null)
  const [isConnected, setIsConnected] = useState(false)

  // Mutable refs survive re-renders without causing them
  const wsRef             = useRef(null)
  const backoffRef        = useRef(BASE_DELAY)
  const reconnectTimerRef = useRef(null)

  useEffect(() => {
    // `alive` guards all async callbacks against post-unmount state updates
    let alive = true

    function connect() {
      if (!alive) return

      // setTimeout(0) lets StrictMode's first-mount cleanup complete before the
      // real connection opens. Without this, StrictMode unmounts and remounts the
      // component synchronously; the cleanup closes the socket from mount #1 just
      // as mount #2 is trying to use it, leaving the connection in a broken state.
      reconnectTimerRef.current = setTimeout(() => {
        if (!alive) return

        const ws = new WebSocket(WS_URL)
        wsRef.current = ws

        ws.onopen = () => {
          // Successful (re)connection — reset backoff so the next failure
          // starts from 1s again rather than wherever the counter had climbed.
          backoffRef.current = BASE_DELAY
          setIsConnected(true)
        }

        ws.onmessage = (event) => {
          try {
            const data = JSON.parse(event.data)
            setSnapshot(data)
          } catch {
            // Silently drop malformed frames — never corrupt state with bad JSON
          }
        }

        ws.onerror = () => {
          // Revert UI immediately. onclose always fires next, so we let onclose
          // own the reconnect scheduling to avoid double-queuing a timer.
          setIsConnected(false)
          setSnapshot(null)
        }

        ws.onclose = () => {
          if (!alive) return  // Unmounted — do not schedule another connection

          setIsConnected(false)
          setSnapshot(null)   // Clear stale data so loading screen shows while reconnecting

          // Exponential backoff: read current delay, then double it for next failure
          const delay = backoffRef.current
          backoffRef.current = Math.min(delay * 2, MAX_DELAY)
          reconnectTimerRef.current = setTimeout(connect, delay)
        }
      }, 0)
    }

    connect()

    return () => {
      alive = false
      clearTimeout(reconnectTimerRef.current)
      if (wsRef.current) {
        // Null handlers before close so the onclose callback cannot fire after
        // unmount and schedule a reconnect into a dead component tree.
        wsRef.current.onclose = null
        wsRef.current.onerror = null
        wsRef.current.close()
      }
    }
  }, []) // Intentionally empty: connect once on mount, tear down on unmount

  return { snapshot, isConnected }
}
