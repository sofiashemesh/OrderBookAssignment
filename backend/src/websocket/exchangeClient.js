import { sign, randomUUID } from 'crypto';
import WebSocket from 'ws';
import { config } from '../config.js';
import { processSnapshot, processDelta } from '../services/orderBookService.js';

const BASE_DELAY = 1000;   // 1s initial backoff
const MAX_DELAY  = 30000;  // 30s cap

// ─── Auth ────────────────────────────────────────────────────────────────────────────

async function getWebsocketToken() {
  const nonce     = Date.now();
  const timestamp = Date.now();
  const apiKeyId  = config.inxApiKey;

  const data          = JSON.stringify({ nonce, timestamp, apiKeyId });
  const signedContext = sign('sha256', Buffer.from(data), config.inxApiSecret).toString('base64');

  const res = await fetch(`${config.inxRestUrl}/api/createToken`, {
    method: 'POST',
    headers: {
      nonce:         String(nonce),
      timestamp:     String(timestamp),
      apiKeyId,
      signedContext,
    },
  });

  const body = await res.json();

  if (!res.ok) {
    throw new Error(`createToken failed: ${res.status} ${JSON.stringify(body)}`);
  }

  return body.websocketToken;
}

// ─── WebSocket connection ─────────────────────────────────────────────────────────────

function openConnection(onOpen, onClose) {
  // isFirstMessage resets on every (re)connect so the first ORDER_BOOK frame
  // is always treated as a full snapshot, never as an incremental delta.
  let isFirstMessage = true;

  getWebsocketToken()
    .then(token => {
      const ws = new WebSocket(config.inxWsUrl, {
        headers: {
          authorization: token,
          apiKey: config.inxApiKey,
        },
      });

      // Prevent unhandled 'error' events from throwing a fatal exception
      // and crashing the Node.js process before onclose can schedule a retry.
      ws.on('error', (err) => {
        console.error('[WS] error:', err.message);
      });

      ws.on('open', () => {
        console.log('[WS] OPEN');
        isFirstMessage = true;
        onOpen();

        ws.send(JSON.stringify({
          event: 'orderBook/subscribeOrderBook',
          data: {
            marketName:      'BTC-USD',
            depth:           20,
            clientRequestId: randomUUID(),
          },
        }));
        console.log('[WS] Subscribed to BTC-USD order book');
      });

      ws.on('message', (data) => {
        const message = JSON.parse(data.toString());

        if (message.event !== 'ORDER_BOOK') {
          console.log('[WS] Ignored non-orderbook message:', message.event);
          return;
        }

        if (isFirstMessage) {
          processSnapshot(message);
          isFirstMessage = false;
          console.log('[WS] snapshot processed');
        } else {
          for (const { price, amount } of message.buy) {
            processDelta({ side: 'buy', price, amount });
          }
          for (const { price, amount } of message.sell) {
            processDelta({ side: 'sell', price, amount });
          }
          console.log('[WS] delta processed — buy:', message.buy.length, 'sell:', message.sell.length);
        }
      });

      ws.on('ping', () => {
        ws.pong();
        console.log('[WS] PONG sent');
      });

      ws.on('close', (code, reason) => {
        console.log('[WS] close — code:', code, 'reason:', reason.toString());
        onClose();
      });
    })
    .catch(err => {
      console.error('[WS] token error:', err.message);
      onClose();
    });
}

// ─── Entry point (called from server.js) ─────────────────────────────────────────────

export function initExchangeClient() {
  let backoffDelay = BASE_DELAY;

  function connect() {
    openConnection(
      // onOpen: successful connection — reset backoff so the next failure starts fresh
      () => { backoffDelay = BASE_DELAY; },
      // onClose: connection lost or token failed — schedule retry with exponential backoff
      () => {
        const delay = backoffDelay;
        backoffDelay = Math.min(backoffDelay * 2, MAX_DELAY);
        console.log(`[WS] Reconnecting in ${delay}ms...`);
        setTimeout(connect, delay);
      }
    );
  }

  connect();
}
