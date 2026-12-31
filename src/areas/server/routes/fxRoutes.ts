import express from 'express';
import { FxService } from '../services/FxService';

export const fxRouter = express.Router();

fxRouter.get('/rate', async (req, res) => {
  try {
    // currency-fixed: a rate lookup's default pair, not an amount
    const from = (req.query.from as string || 'USD').toUpperCase();
    const to = (req.query.to as string || 'EUR').toUpperCase();
    const rate = await FxService.getRate(from, to);
    res.json({ from, to, rate, timestamp: new Date().toISOString() });
  } catch (error) {
    console.error('[FX] rate lookup failed:', error);
    res.status(503).json({ error: 'Exchange rates are unavailable' });
  }
});

fxRouter.get('/rates/:base', async (req, res) => {
  try {
    // currency-fixed: a rate lookup's default base, not an amount
    const base = (req.params.base || 'USD').toUpperCase();
    const rates = await FxService.getRatesForBase(base);
    res.json({ base, rates, timestamp: new Date().toISOString() });
  } catch (error) {
    console.error('[FX] rate lookup failed:', error);
    res.status(503).json({ error: 'Exchange rates are unavailable' });
  }
});
