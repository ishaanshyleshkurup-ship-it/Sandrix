const express = require('express');
const { identify } = require('../middleware/identify');
const { spendCurrency } = require('../lib/wallet');

const router = express.Router();

// GET /api/wallet — current balances
router.get('/wallet', identify, (req, res) => {
  res.json({ cash: req.player.cash, diamonds: req.player.diamonds });
});

// POST /api/wallet/spend  { currency: 'cash'|'diamonds', amount: number, reason: string }
// This is the ONLY client-triggerable currency mutation. Anything that
// CREDITS currency (mission rewards, achievements, level completion,
// admin grants) must be decided and called server-side by the game
// logic itself — never exposed as a route a client can call directly,
// or anyone could just POST themselves diamonds.
router.post('/wallet/spend', identify, async (req, res) => {
  const { currency, amount, reason } = req.body || {};
  if (!['cash', 'diamonds'].includes(currency)) {
    return res.status(400).json({ error: 'invalid_currency' });
  }
  if (!Number.isInteger(amount) || amount <= 0) {
    return res.status(400).json({ error: 'invalid_amount' });
  }
  try {
    const wallet = await spendCurrency(req.player.id, currency, amount, reason || 'client_spend');
    res.json({ ok: true, wallet });
  } catch (err) {
    if (err.code === 'insufficient_funds') {
      return res.status(402).json({ error: 'insufficient_funds' });
    }
    console.error('[wallet/spend] error', err);
    res.status(500).json({ error: 'spend_failed' });
  }
});

module.exports = router;
