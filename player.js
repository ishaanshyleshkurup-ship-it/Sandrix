const express = require('express');
const { identify } = require('../middleware/identify');

const router = express.Router();

// GET /api/me — resolves identity (creating the account on first call)
// and returns profile + wallet. Frontend should call this once on load.
router.get('/me', identify, (req, res) => {
  res.json({
    id: req.player.id,
    username: req.player.username,
    avatarUrl: req.player.avatarUrl,
    isGuest: req.player.isGuest,
    wallet: { cash: req.player.cash, diamonds: req.player.diamonds },
  });
});

module.exports = router;
