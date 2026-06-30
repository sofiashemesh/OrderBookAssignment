import express from 'express';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import { config } from './config.js';
import orderBookRoutes from './api/routes.js';
import { initBroadcastLoop } from './services/orderBookService.js';
import { initExchangeClient } from './websocket/exchangeClient.js';

const app = express();
app.use(express.json());

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', 'http://localhost:5173');
  res.setHeader('Access-Control-Allow-Methods', 'GET');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  next();
});

app.use('/api/orderbook', orderBookRoutes);

const httpServer = createServer(app);
const wss = new WebSocketServer({ server: httpServer });

wss.on('connection', (ws) => {
  console.log('[WS] Frontend client connected');
  ws.on('close', () => console.log('[WS] Frontend client disconnected'));
});

httpServer.listen(config.port, () => {
  console.log(`[Server] HTTP + WebSocket listening on port ${config.port}`);
  initBroadcastLoop(wss);
  initExchangeClient();
});
