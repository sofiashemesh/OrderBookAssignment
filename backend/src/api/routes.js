import { Router } from 'express';
import { latestStatsCache } from '../services/orderBookService.js';

const router = Router();

// O(1) stats read straight from the broadcast cache — no recomputation needed.
router.get('/stats', (req, res) => {
  if (!latestStatsCache) {
    // Cache is null until the first snapshot has been processed and broadcast.
    return res.status(503).json({ error: 'Order book not yet initialized' });
  }
  return res.json({
    spread: latestStatsCache.stats.spread,
    midPrice: latestStatsCache.stats.midPrice,
  });
});

export default router;
