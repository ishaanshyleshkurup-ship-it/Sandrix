require('dotenv').config();
const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

/* ============================================================
   ACCOUNTS + WALLETS — Phase 1 backend foundation.
   Identity is resolved from a CrazyGames user token or a guest id
   (see middleware/identify.js). Nothing here touches the live game
   loop below; it's a separate REST surface the frontend calls
   alongside the existing socket connection.
   ============================================================ */
const playerRoutes = require('./routes/player');
const walletRoutes = require('./routes/wallet');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.use('/api', playerRoutes);
app.use('/api', walletRoutes);

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.get('/projector', (req, res) => res.sendFile(path.join(__dirname, 'public', 'projector.html')));

/* ============================================================
   CONSTANTS — copied verbatim from the single-player build,
   which is the single source of truth for game balance.
   ============================================================ */
const STARTING_CASH = 100000;
const ROUND_DURATION = 90;
const TOTAL_ROUNDS = 5;
const TICK_SECONDS_BY_ROUND = { 1: 10, 2: 8, 3: 6, 4: 4, 5: 2 };
const FOMO_SPIKE_THRESHOLD = 0.08; // buying into a stock that jumped 8%+ in the last tick costs an entry premium
const SCRAMBLE_WINDOW_SEC = 5;     // trades inside the last N seconds of a round cost extra

const ALL_STOCKS = [
  { id: 'TCHC', name: 'TechCorp', basePrice: 2480, color: '#7f5af0', sector: 'Tech' },
  { id: 'RHUB', name: 'RetailHub', basePrice: 1120, color: '#ef4565', sector: 'Retail' },
  { id: 'ENOW', name: 'EnergyNow', basePrice: 890, color: '#2cb67d', sector: 'Energy' },
  { id: 'FINT', name: 'FinTrust', basePrice: 3200, color: '#f4c430', sector: 'Finance' },
  { id: 'PHRM', name: 'PharmaX', basePrice: 560, color: '#38bdf8', sector: 'Health' },
  { id: 'AERO', name: 'AeroDynamics', basePrice: 4100, color: '#f9a826', sector: 'Industrial' },
  { id: 'BLD',  name: 'BuildMat', basePrice: 750, color: '#2cb67d', sector: 'Materials' },
  { id: 'NEXA', name: 'NexaMotors', basePrice: 1850, color: '#ef4565', sector: 'Industrial' },
  { id: 'QCOM', name: 'QuantumComm', basePrice: 2900, color: '#7f5af0', sector: 'Tech' },
  { id: 'VITA', name: 'VitaHealth', basePrice: 1340, color: '#38bdf8', sector: 'Health' }
];

const NEWS = [
  { text: 'TechCorp lands ₹500Cr govt contract — shares surge!', effect: { TCHC: 0.25 } },
  { text: 'RetailHub Q3 profits miss estimates. Investors sell off.', effect: { RHUB: -0.20 } },
  { text: 'Crude oil prices surge 12% globally. Energy sector gains.', effect: { ENOW: 0.30, RHUB: -0.10 } },
  { text: 'RBI cuts repo rate by 25bps — financial stocks cheer.', effect: { FINT: 0.20, TCHC: 0.15 } },
  { text: 'PharmaX receives DCGI approval for blockbuster drug.', effect: { PHRM: 0.35 } },
  { text: 'FinTrust faces RBI audit probe — shares under pressure.', effect: { FINT: -0.25 } },
  { text: 'Global AI boom lifts tech stocks across the board.', effect: { TCHC: 0.20, FINT: 0.10 } },
  { text: 'EnergyNow wins ₹1,200Cr solar tender from MNRE.', effect: { ENOW: 0.25 } }
];

const DIFF_PROFILES = {
  'standard': { 1: 0.10, 2: 0.15, 3: 0.20, 4: 0.25, 5: 0.30 },
  'high':     { 1: 0.20, 2: 0.25, 3: 0.35, 4: 0.45, 5: 0.50 },
  'hyper':    { 1: 0.40, 2: 0.50, 3: 0.65, 4: 0.80, 5: 0.95 }
};

const DIFF_CONFIG = {
  'standard': { rewPen: 0.5, brokLim: 40, brokFee: 500, infSec: 45000, infPct: 0.02, paperBase: 1000, whaleBase: 500, fomoPct: 0.04, scrambleFee: 300, correlationPct: 0.05, impactQty: 30, impactPct: 0.02 },
  'high':     { rewPen: 1.0, brokLim: 20, brokFee: 1500, infSec: 30000, infPct: 0.05, paperBase: 5000, whaleBase: 2000, fomoPct: 0.07, scrambleFee: 800, correlationPct: 0.08, impactQty: 20, impactPct: 0.035 },
  'hyper':    { rewPen: 2.0, brokLim: 10, brokFee: 3000, infSec: 20000, infPct: 0.10, paperBase: 10000, whaleBase: 5000, fomoPct: 0.10, scrambleFee: 1500, correlationPct: 0.12, impactQty: 12, impactPct: 0.05 }
};

let currentDifficulty = 'high';
let activeStockCount = 7;

const BASE_CHALLENGES = {
  vol_trader: { id: 'vol_trader', title: "Volume Trader", desc: "Execute 5 trades before this round ends.", reward: 5000, penalty: 4000 },
  diamond_hands: { id: 'diamond_hands', title: "Diamond Hands", desc: "Do not sell any stock for the rest of this round.", reward: 6000, penalty: 5000 },
  liquidator: { id: 'liquidator', title: "Liquidator", desc: "Have exactly 0 stock holdings when this round ends.", reward: 8000, penalty: 6000 },
  diversifier: { id: 'diversifier', title: "Diversifier", desc: "Hold 4 or more different stocks when this round ends.", reward: 6000, penalty: 4500 },
  sharpshooter: { id: 'sharpshooter', title: "Sharpshooter", desc: "Land at least one profitable sale before this round ends.", reward: 5500, penalty: 4000 }
};

const BASE_ACH_DEFS = {
  trade_1: { title: "Initiation", desc: "1 Trade", type: "trades", target: 1, rewardType: "nw_pct", rewardAmt: 0.02 },
  trade_5: { title: "Active", desc: "5 Trades", type: "trades", target: 5, rewardType: "cash_pct", rewardAmt: 0.02 },
  trade_15: { title: "Day Trader", desc: "15 Trades", type: "trades", target: 15, rewardType: "stock", stockId: "TCHC", rewardAmt: 5 },
  trade_30: { title: "High Freq", desc: "30 Trades", type: "trades", target: 30, rewardType: "nw_pct", rewardAmt: 0.05 },
  trade_50: { title: "Machine Gun", desc: "50 Trades", type: "trades", target: 50, rewardType: "cash_pct", rewardAmt: 0.10 },
  nw_110: { title: "Piggy Bank", desc: "₹1.1L NW", type: "nw", target: 110000, rewardType: "nw_pct", rewardAmt: 0.02 },
  nw_125: { title: "Moving Up", desc: "₹1.25L NW", type: "nw", target: 125000, rewardType: "stock", stockId: "RHUB", rewardAmt: 5 },
  nw_150: { title: "150k Club", desc: "₹1.5L NW", type: "nw", target: 150000, rewardType: "nw_pct", rewardAmt: 0.03 },
  nw_200: { title: "Big Leaguer", desc: "₹2.0L NW", type: "nw", target: 200000, rewardType: "stock", stockId: "ENOW", rewardAmt: 10 },
  nw_250: { title: "Quarter Mil", desc: "₹2.5L NW", type: "nw", target: 250000, rewardType: "nw_pct", rewardAmt: 0.05 },
  nw_300: { title: "Diamond", desc: "₹3.0L NW", type: "nw", target: 300000, rewardType: "stock", stockId: "FINT", rewardAmt: 10 },
  nw_400: { title: "Rocketman", desc: "₹4.0L NW", type: "nw", target: 400000, rewardType: "nw_pct", rewardAmt: 0.08 },
  nw_500: { title: "Half Mil", desc: "₹5.0L NW", type: "nw", target: 500000, rewardType: "stock", stockId: "PHRM", rewardAmt: 15 },
  nw_1000: { title: "The Whale", desc: "₹10L NW", type: "nw", target: 1000000, rewardType: "nw_pct", rewardAmt: 0.10 },
  round_2: { title: "Survivor", desc: "Reach Rnd 2", type: "round", target: 2, rewardType: "cash_pct", rewardAmt: 0.02 },
  round_3: { title: "Veteran", desc: "Reach Rnd 3", type: "round", target: 3, rewardType: "cash_pct", rewardAmt: 0.03 },
  round_4: { title: "Elite", desc: "Reach Rnd 4", type: "round", target: 4, rewardType: "cash_pct", rewardAmt: 0.04 },
  round_5: { title: "Endgame", desc: "Reach Rnd 5", type: "round", target: 5, rewardType: "cash_pct", rewardAmt: 0.05 },
  div_5: { title: "Diversified", desc: "Hold 5 assets", type: "diverse", target: 5, rewardType: "nw_pct", rewardAmt: 0.05 },
  hld_100: { title: "Hoarder", desc: "Hold 100x shs", type: "hoard", target: 100, rewardType: "cash_pct", rewardAmt: 0.10 }
};

function getScaledAchs() {
  const mult = DIFF_CONFIG[currentDifficulty].rewPen;
  let scaled = {};
  for (let k in BASE_ACH_DEFS) {
    let a = { ...BASE_ACH_DEFS[k] };
    if (a.rewardType === 'stock') {
      a.rewardAmt = Math.max(1, Math.round(a.rewardAmt * mult));
      a.rewardText = `+${a.rewardAmt} ${a.stockId}`;
    } else {
      a.rewardAmt = Number((a.rewardAmt * mult).toFixed(3));
      a.rewardText = `+${Math.round(a.rewardAmt * 100)}% ${a.rewardType === 'nw_pct' ? 'NW' : 'Cash'}`;
    }
    scaled[k] = a;
  }
  return scaled;
}

function getScaledChallenges() {
  const mult = DIFF_CONFIG[currentDifficulty].rewPen;
  let scaled = {};
  for (let k in BASE_CHALLENGES) {
    let c = { ...BASE_CHALLENGES[k] };
    c.reward = Math.round(c.reward * mult);
    c.penalty = Math.round(c.penalty * mult);
    scaled[k] = c;
  }
  return scaled;
}

/* ============================================================
   STATE
   ============================================================ */
let gameState = {
  running: false, paused: false, round: 1, sessionOver: false,
  roundSecondsLeft: ROUND_DURATION, tickSecondsLeft: TICK_SECONDS_BY_ROUND[1],
  stocks: [], news: 'Waiting for host to initialize the session...', starAssetId: null,
  roundStartPrices: {}
};

let players = {};
let socketToPlayerId = {};
let playerIdToSocket = {};
let gameInterval = null;
let globalTick = 0;

function getFreshStocks(count) { return JSON.parse(JSON.stringify(ALL_STOCKS.slice(0, count))); }
function genPlayerId() { return 'p_' + Math.random().toString(36).slice(2, 10); }

function calculateNetWorth(player) {
  if (!player) return 0;
  let w = player.cash || 0;
  for (const id in player.holdings) {
    const s = gameState.stocks.find(x => x.id === id);
    if (s) w += (player.holdings[id].qty || 0) * s.price;
  }
  return Math.round(w);
}

function buildLeaderboard() {
  let sorted = Object.values(players)
    .map(p => ({ id: p.id, name: p.name, netWorth: calculateNetWorth(p), isBot: !!p.isBot, connected: !!p.connected }))
    .sort((a, b) => b.netWorth - a.netWorth);
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0 && sorted[i].netWorth === sorted[i-1].netWorth) sorted[i].rank = sorted[i-1].rank;
    else sorted[i].rank = i + 1;
  }
  return sorted;
}

function buildAdminState() {
  return { gameState, players: buildLeaderboard(), news: NEWS.map(n => n.text), currentDifficulty, activeStockCount };
}
function broadcastAdminState() { io.to('admins').emit('admin_state', buildAdminState()); }

function getPenaltySlab(nw, baseFine) {
  if (nw >= 1000000) return baseFine * 10;
  if (nw >= 500000) return baseFine * 5;
  if (nw >= 300000) return baseFine * 3;
  if (nw >= 150000) return baseFine * 1.5;
  return baseFine;
}

function chooseStarAsset() {
  const s = gameState.stocks[Math.floor(Math.random() * gameState.stocks.length)];
  gameState.starAssetId = s.id;
}

function snapshotRoundStartPrices() {
  gameState.roundStartPrices = {};
  gameState.stocks.forEach(s => { gameState.roundStartPrices[s.id] = s.price; });
}

/* ============================================================
   GAME LIFECYCLE
   ============================================================ */
function initGame() {
  globalTick = 0;
  gameState.stocks = getFreshStocks(activeStockCount);
  gameState.stocks.forEach(d => {
    let hist = [d.basePrice];
    for (let i = 0; i < 39; i++) {
      hist.push(Math.max(10, Math.round(hist[hist.length-1] * (1 + (Math.random()-0.50)*0.2))));
    }
    d.price = hist[hist.length - 1]; d.hist = hist; d.newsOffset = 0;
  });

  gameState.running = true; gameState.paused = false; gameState.round = 1; gameState.sessionOver = false;
  gameState.roundSecondsLeft = ROUND_DURATION; gameState.tickSecondsLeft = TICK_SECONDS_BY_ROUND[1];
  gameState.news = 'Markets Open! Build your net worth across 5 intense rounds!';

  chooseStarAsset();
  snapshotRoundStartPrices();

  for (const id in players) {
    const p = players[id];
    if (p.isBot) continue;
    p.cash = STARTING_CASH;
    p.holdings = {};
    p.trades = 0;
    p.achievements = [];
    p.roundPurchases = {};
    p.lastTradeTime = Date.now();
    p.activeChallenge = null;
    p.roundTradeCount = 0;
    p.roundSellCount = 0;
  }

  if (gameInterval) clearInterval(gameInterval);
  gameInterval = setInterval(serverTick, 1000);
  io.emit('marketStarted', gameState);
  io.emit('news_update', gameState.news);
  broadcastAdminState();
}

// Evaluated continuously (every tick + after every trade), matching single-player's
// behavior of checking achievements on every syncUI() call rather than only at round-end.
function evalAchievements(player) {
  const achs = getScaledAchs();
  const nw = calculateNetWorth(player);
  const keys = Object.keys(player.holdings);
  let maxHold = 0;
  keys.forEach(k => { if (player.holdings[k].qty > maxHold) maxHold = player.holdings[k].qty; });

  Object.keys(achs).forEach(id => {
    if (!player.achievements) player.achievements = [];
    if (player.achievements.includes(id)) return;
    const a = achs[id];
    let criteriaMet = false;
    if (a.type === 'trades' && player.trades >= a.target) criteriaMet = true;
    if (a.type === 'nw' && nw >= a.target) criteriaMet = true;
    if (a.type === 'round' && gameState.round >= a.target) criteriaMet = true;
    if (a.type === 'diverse' && keys.length >= a.target) criteriaMet = true;
    if (a.type === 'hoard' && maxHold >= a.target) criteriaMet = true;

    if (criteriaMet) {
      player.achievements.push(id);
      if (a.rewardType === 'nw_pct') player.cash += Math.round(nw * a.rewardAmt);
      else if (a.rewardType === 'cash_pct') player.cash += Math.round(player.cash * a.rewardAmt);
      else if (a.rewardType === 'stock') {
        if (!player.holdings[a.stockId]) player.holdings[a.stockId] = { qty: 0, avg: 0, lastTick: 0, lastPrice: 0 };
        player.holdings[a.stockId].qty += a.rewardAmt;
      }
      if (playerIdToSocket[player.id]) io.to(playerIdToSocket[player.id]).emit('ach_unlocked', a);
    }
  });
}

function checkChallengeProgress(player, sellWasProfitable) {
  if (!player.activeChallenge) return;
  const c = player.activeChallenge;
  const sockId = playerIdToSocket[player.id];

  if (c.id === 'vol_trader' && player.roundTradeCount >= 5) {
    player.cash += c.reward;
    if (sockId) io.to(sockId).emit('trade_success', `CHALLENGE WON! ${c.title} — +₹${c.reward}`);
    player.activeChallenge = null;
  } else if (c.id === 'diamond_hands' && player.roundSellCount > 0) {
    player.cash = Math.max(0, player.cash - c.penalty);
    if (sockId) io.to(sockId).emit('penalty', `CHALLENGE FAILED! ${c.title} — -₹${c.penalty}`);
    player.activeChallenge = null;
  } else if (c.id === 'sharpshooter' && sellWasProfitable) {
    player.cash += c.reward;
    if (sockId) io.to(sockId).emit('trade_success', `CHALLENGE WON! ${c.title} — +₹${c.reward}`);
    player.activeChallenge = null;
  }
}

/* Correlation Blindspot Tax: 2+ held stocks in the same sector that both
   dropped since the round began — punishes "fake diversification". */
function applyCorrelationTax(player) {
  const cnf = DIFF_CONFIG[currentDifficulty];
  const sectorGroups = {};
  Object.keys(player.holdings).forEach(id => {
    const s = gameState.stocks.find(x => x.id === id);
    if (!s) return;
    const startPrice = gameState.roundStartPrices[id];
    if (startPrice && s.price < startPrice) {
      if (!sectorGroups[s.sector]) sectorGroups[s.sector] = [];
      sectorGroups[s.sector].push(s);
    }
  });
  Object.keys(sectorGroups).forEach(sector => {
    const dropped = sectorGroups[sector];
    if (dropped.length >= 2) {
      let clusterValue = 0;
      dropped.forEach(s => { clusterValue += s.price * player.holdings[s.id].qty; });
      const tax = Math.round(clusterValue * cnf.correlationPct);
      if (tax > 0) {
        player.cash = Math.max(0, player.cash - tax);
        const sockId = playerIdToSocket[player.id];
        if (sockId) io.to(sockId).emit('penalty', `CORRELATION BLINDSPOT! ${dropped.map(s=>s.id).join(' + ')} are all ${sector} stocks that dropped together. ₹${tax} tax.`);
      }
    }
  });
}

function serverTick() {
  try {
    if (!gameState.running || gameState.paused) return;

    gameState.roundSecondsLeft--;
    gameState.tickSecondsLeft--;

    let now = Date.now();
    const cnf = DIFF_CONFIG[currentDifficulty];
    const chals = getScaledChallenges();

    for (let id in players) {
      let p = players[id];
      if (!p) continue;

      if (p.isBot) {
        if (Math.random() < 0.30) {
          const s = gameState.stocks[Math.floor(Math.random() * gameState.stocks.length)];
          const wantsBuy = Math.random() > 0.48;
          const qty = Math.floor(Math.random() * 20) + 5;
          const totalCost = s.price * qty;
          if (wantsBuy && p.cash >= totalCost) {
            p.cash -= totalCost;
            if (!p.holdings[s.id]) p.holdings[s.id] = { qty: 0, avg: s.price };
            p.holdings[s.id].qty += qty;
          } else if (!wantsBuy && p.holdings[s.id] && p.holdings[s.id].qty >= qty) {
            p.cash += totalCost;
            p.holdings[s.id].qty -= qty;
            if (p.holdings[s.id].qty === 0) delete p.holdings[s.id];
          }
        }
        continue;
      }

      // Inflation Tax
      if (now - p.lastTradeTime > cnf.infSec) {
        let penalty = Math.floor(p.cash * cnf.infPct);
        if (penalty > 0) {
          p.cash -= penalty;
          p.lastTradeTime = now;
          if (playerIdToSocket[p.id]) io.to(playerIdToSocket[p.id]).emit('penalty', `Inflation Tax! ${Math.round(cnf.infPct*100)}% cash deducted (₹${penalty}) for inactivity.`);
        }
      }

      // Challenge Offer
      if (!p.activeChallenge && gameState.roundSecondsLeft > 30 && Math.random() < 0.02) {
        const keys = Object.keys(chals);
        const cheapestPrice = gameState.stocks.length ? Math.min(...gameState.stocks.map(s => s.price)) : Infinity;
        const canAffordTrade = p.cash >= cheapestPrice;
        const filteredKeys = canAffordTrade ? keys : keys.filter(k => k !== 'vol_trader');
        if (filteredKeys.length > 0) {
          const randomChallenge = chals[filteredKeys[Math.floor(Math.random() * filteredKeys.length)]];
          if (playerIdToSocket[p.id]) io.to(playerIdToSocket[p.id]).emit('offer_challenge', randomChallenge);
        }
      }

      // Achievements are evaluated continuously, matching single-player's per-render check
      evalAchievements(p);
      if (playerIdToSocket[p.id]) io.to(playerIdToSocket[p.id]).emit('player_sync', p);
    }

    if (gameState.tickSecondsLeft <= 0) {
      globalTick++;
      gameState.tickSecondsLeft = TICK_SECONDS_BY_ROUND[gameState.round] || 10;

      if (Math.random() > 0.65) {
        const ev = NEWS[Math.floor(Math.random() * NEWS.length)];
        gameState.news = ev.text;
        gameState.stocks.forEach(s => {
          if (ev.effect[s.id]) {
            s.newsOffset = ev.effect[s.id];
            if (s.newsOffset < 0) {
              for (let pid in players) {
                let p = players[pid];
                if (!p.isBot && p.holdings && p.holdings[s.id]) {
                  let nw = calculateNetWorth(p);
                  let val = p.holdings[s.id].qty * s.price;
                  if (val / nw > 0.8) {
                    let fine = Math.round(getPenaltySlab(nw, cnf.whaleBase));
                    p.cash = Math.max(0, p.cash - fine);
                    if (playerIdToSocket[p.id]) io.to(playerIdToSocket[p.id]).emit('penalty', `Whale Tax! Over 80% concentrated in ${s.id} during bad news. ₹${fine} fine.`);
                  }
                }
              }
            }
          }
        });
        io.emit('news_update', gameState.news);
      }

      const currentVol = DIFF_PROFILES[currentDifficulty][gameState.round] || 0.3;
      gameState.stocks.forEach(s => {
        const drift = (s.basePrice - s.price) / s.basePrice * 0.05;
        let changeFactor = (Math.random() - 0.50) * currentVol + drift;
        if (s.id === gameState.starAssetId) changeFactor += (currentVol * 0.25);
        if (s.newsOffset === undefined) s.newsOffset = 0;
        s.newsOffset *= 0.60;
        s.price = Math.max(10, Math.round(s.price * (1 + changeFactor + s.newsOffset)));
        s.hist.push(s.price);
        if (s.hist.length > 40) s.hist.shift();
      });
    }

    if (gameState.roundSecondsLeft <= 0) {
      for (let id in players) {
        let p = players[id];
        if (!p || p.isBot) continue;

        if (p.activeChallenge) {
          let success = false;
          let cId = p.activeChallenge.id;
          if (cId === 'vol_trader' && p.roundTradeCount >= 5) success = true;
          if (cId === 'diamond_hands' && p.roundSellCount === 0) success = true;
          if (cId === 'liquidator' && Object.keys(p.holdings).length === 0) success = true;
          if (cId === 'diversifier' && Object.keys(p.holdings).length >= 4) success = true;

          if (success) {
            p.cash += p.activeChallenge.reward;
            if (playerIdToSocket[p.id]) io.to(playerIdToSocket[p.id]).emit('trade_success', `CHALLENGE WON! +₹${p.activeChallenge.reward}`);
          } else {
            p.cash = Math.max(0, p.cash - p.activeChallenge.penalty);
            if (playerIdToSocket[p.id]) io.to(playerIdToSocket[p.id]).emit('penalty', `CHALLENGE FAILED! -₹${p.activeChallenge.penalty} penalty applied.`);
          }
        }

        applyCorrelationTax(p);

        p.roundPurchases = {};
        p.activeChallenge = null;
        p.roundTradeCount = 0;
        p.roundSellCount = 0;
        if (playerIdToSocket[p.id]) io.to(playerIdToSocket[p.id]).emit('player_sync', p);
      }

      if (gameState.starAssetId) {
        const s = gameState.stocks.find(x => x.id === gameState.starAssetId);
        if (s) { s.newsOffset = -0.40; io.emit('penalty', `BUBBLE BURST! ${s.id} just crashed heavily at round end.`); }
      }

      if (gameState.round < TOTAL_ROUNDS) {
        gameState.round++;
        gameState.roundSecondsLeft = ROUND_DURATION;
        gameState.tickSecondsLeft = TICK_SECONDS_BY_ROUND[gameState.round];
        chooseStarAsset();
        snapshotRoundStartPrices();
        io.emit('round_update', gameState.round);
      } else {
        gameState.running = false;
        gameState.sessionOver = true;
        clearInterval(gameInterval);
        io.emit('game_over', buildLeaderboard());
        broadcastAdminState();
        return;
      }
    }

    io.emit('tick', { gameState, leaderboard: buildLeaderboard() });
    broadcastAdminState();
  } catch (e) {
    console.error("Tick error handled gracefully:", e);
  }
}

/* ============================================================
   SOCKET HANDLERS
   ============================================================ */
io.on('connection', (socket) => {
  socket.emit('init_data', { gameState, leaderboard: buildLeaderboard(), achDefs: getScaledAchs(), chalDefs: getScaledChallenges(), config: DIFF_CONFIG[currentDifficulty], difficulty: currentDifficulty });

  socket.on('identify', (clientPlayerId) => {
    let playerId = clientPlayerId;
    if (!playerId || !players[playerId]) {
      playerId = genPlayerId();
      players[playerId] = {
        id: playerId, name: `Trader ${Math.floor(Math.random() * 900) + 100}`,
        nameSet: false, cash: STARTING_CASH, holdings: {}, trades: 0,
        achievements: [], roundPurchases: {}, lastTradeTime: Date.now(),
        connected: true, activeChallenge: null, roundTradeCount: 0, roundSellCount: 0
      };
    } else {
      players[playerId].connected = true;
    }
    socketToPlayerId[socket.id] = playerId;
    playerIdToSocket[playerId] = socket.id;
    socket.emit('identified', playerId);
    socket.emit('init_data', { player: players[playerId], gameState, leaderboard: buildLeaderboard(), achDefs: getScaledAchs(), chalDefs: getScaledChallenges(), config: DIFF_CONFIG[currentDifficulty], difficulty: currentDifficulty });
    broadcastAdminState();
  });

  socket.on('set_name', (name) => {
    const playerId = socketToPlayerId[socket.id];
    const p = playerId && players[playerId];
    if (p && name && name.trim()) { p.name = name.trim().slice(0, 18); p.nameSet = true; }
    if (p) socket.emit('player_sync', p);
    broadcastAdminState();
  });

  socket.on('accept_challenge', (chal) => {
    const p = players[socketToPlayerId[socket.id]];
    if (p && !p.activeChallenge) {
      p.activeChallenge = chal;
      socket.emit('trade_success', `Challenge Accepted: ${chal.title}`);
      socket.emit('player_sync', p);
    }
  });

  socket.on('trade', ({ type, stockId, qty }) => {
    const p = players[socketToPlayerId[socket.id]];
    if (!p || p.isBot) return;
    if (!gameState.running || gameState.paused) return socket.emit('trade_error', 'Trading closed!');

    qty = parseInt(qty);
    if (!qty || qty < 1) return socket.emit('trade_error', 'Quantity must be >= 1');

    const s = gameState.stocks.find(x => x.id === stockId);
    if (!s) return;

    const totalCost = s.price * qty;
    p.lastTradeTime = Date.now();
    const cnf = DIFF_CONFIG[currentDifficulty];
    const isScramble = gameState.roundSecondsLeft <= SCRAMBLE_WINDOW_SEC;

    if (type === 'buy') {
      let fee = 0;
      let currentRoundPurchases = p.roundPurchases[s.id] || 0;
      if (currentRoundPurchases + qty > cnf.brokLim) {
        let overage = (currentRoundPurchases + qty) - Math.max(cnf.brokLim, currentRoundPurchases);
        fee = overage * cnf.brokFee;
      }
      if (isScramble) fee += cnf.scrambleFee;

      // FOMO Tax: chasing a stock that just spiked hard costs an entry premium.
      const prevTickPrice = s.hist.length > 1 ? s.hist[s.hist.length - 2] : s.price;
      const tickMovePct = prevTickPrice ? (s.price - prevTickPrice) / prevTickPrice : 0;
      const isFomo = tickMovePct >= FOMO_SPIKE_THRESHOLD;
      let fomoFee = 0;
      if (isFomo) { fomoFee = Math.round(totalCost * cnf.fomoPct); fee += fomoFee; }

      if (p.cash < totalCost + fee) return socket.emit('trade_error', `Insufficient cash. Fee: ₹${fee}`);
      if (fee > 0 && !isScramble && fomoFee === 0) socket.emit('penalty', `Brokerage Fee! ₹${fee} charged for exceeding ${cnf.brokLim} unit round limit.`);
      if (isScramble) socket.emit('penalty', `ROUND-END SCRAMBLE! ₹${cnf.scrambleFee} extra fee for trading in the final ${SCRAMBLE_WINDOW_SEC}s.`);
      if (isFomo) socket.emit('penalty', `FOMO TAX! Chasing a ${Math.round(tickMovePct*100)}% spike costs an entry premium. ₹${fomoFee} charged.`);

      p.cash -= (totalCost + fee);
      p.roundPurchases[s.id] = currentRoundPurchases + qty;

      if (!p.holdings[s.id]) p.holdings[s.id] = { qty: 0, avg: 0 };
      const h = p.holdings[s.id];
      h.avg = ((h.avg * h.qty) + totalCost) / (h.qty + qty);
      h.qty += qty;
      h.lastTick = globalTick;
      h.lastPrice = s.price;

      p.trades++;
      p.roundTradeCount++;
      socket.emit('trade_success', `Bought ${qty} × ${s.id}`);
      checkChallengeProgress(p);

    } else if (type === 'sell') {
      if (!p.holdings[s.id] || p.holdings[s.id].qty < qty) return socket.emit('trade_error', 'Insufficient shares.');

      const h = p.holdings[s.id];
      const wasProfitable = s.price > h.avg;

      if (h.lastTick === globalTick && s.price < h.lastPrice) {
        let nw = calculateNetWorth(p);
        let fine = Math.round(getPenaltySlab(nw, cnf.paperBase));
        p.cash = Math.max(0, p.cash - fine);
        socket.emit('penalty', `PAPER HANDS! Sold on same tick for a loss. ₹${fine} fine.`);
      }

      p.cash += totalCost;
      p.holdings[s.id].qty -= qty;
      if (p.holdings[s.id].qty === 0) delete p.holdings[s.id];

      if (isScramble) {
        p.cash = Math.max(0, p.cash - cnf.scrambleFee);
        socket.emit('penalty', `ROUND-END SCRAMBLE! ₹${cnf.scrambleFee} extra fee for trading in the final ${SCRAMBLE_WINDOW_SEC}s.`);
      }

      p.trades++;
      p.roundTradeCount++;
      p.roundSellCount++;
      socket.emit('trade_success', `Sold ${qty} × ${s.id}`);
      checkChallengeProgress(p, wasProfitable);
    }

    // Market Impact: large orders move the price for EVERYONE in the room — the
    // bigger the order relative to typical trade size, the bigger the move.
    // Buys push the price up, sells push it down. Based on absolute size, not
    // % of your own position, so a routine small trade never triggers it — and
    // because it's broadcast to all players, this is the mechanic that makes one
    // player's action visibly move the market for everyone else.
    if (qty >= cnf.impactQty) {
      const impact = Math.min(0.25, cnf.impactPct * (qty / cnf.impactQty));
      const direction = type === 'buy' ? 1 : -1;
      s.price = Math.max(10, Math.round(s.price * (1 + direction * impact)));
      s.hist[s.hist.length - 1] = s.price;
      io.emit('penalty', `MARKET IMPACT! A ${qty}-share ${type} order in ${s.id} moved the price ${direction>0?'up':'down'} ${Math.round(impact*100)}% for everyone.`);
    }
    evalAchievements(p);
    socket.emit('player_sync', p);
    broadcastAdminState();
  });

  socket.on('liquidate_all', () => {
    const p = players[socketToPlayerId[socket.id]];
    if (!p || p.isBot) return;
    if (!gameState.running || gameState.paused) return socket.emit('trade_error', 'Trading closed!');

    let totalValue = 0;
    for (const id in p.holdings) {
      const s = gameState.stocks.find(x => x.id === id);
      if (s) totalValue += s.price * p.holdings[id].qty;
    }
    if (totalValue > 0) {
      p.cash += totalValue;
      p.holdings = {};
      p.lastTradeTime = Date.now();
      p.roundSellCount++;
      socket.emit('trade_success', `Liquidated all holdings for ₹${totalValue}`);
      evalAchievements(p);
      socket.emit('player_sync', p);
      broadcastAdminState();
    }
  });

  socket.on('disconnect', () => {
    const playerId = socketToPlayerId[socket.id];
    if (playerId && players[playerId]) players[playerId].connected = false;
    delete socketToPlayerId[socket.id];
    broadcastAdminState();
  });

  /* ---------- Admin channel ---------- */
  socket.on('admin_join', () => { socket.join('admins'); socket.emit('admin_state', buildAdminState()); });

  socket.on('adminStartGame', () => { initGame(); });

  socket.on('admin_update_settings', ({ difficulty, stockCount }) => {
    if (difficulty && DIFF_CONFIG[difficulty]) currentDifficulty = difficulty;
    if (stockCount) activeStockCount = Math.max(1, Math.min(ALL_STOCKS.length, parseInt(stockCount)));
    broadcastAdminState();
  });

  socket.on('admin_force_news', (idx) => {
    const i = parseInt(idx);
    const ev = (i >= 0 && i < NEWS.length) ? NEWS[i] : NEWS[Math.floor(Math.random() * NEWS.length)];
    gameState.news = ev.text;
    gameState.stocks.forEach(s => { if (ev.effect[s.id]) s.newsOffset = ev.effect[s.id]; });
    io.emit('news_update', gameState.news);
    broadcastAdminState();
  });

  socket.on('admin_add_bot', () => {
    const botId = genPlayerId();
    players[botId] = {
      id: botId, name: `Bot_${Math.floor(Math.random()*9000)+100}`, isBot: true,
      cash: STARTING_CASH, holdings: {}, trades: 0, achievements: [], connected: true
    };
    broadcastAdminState();
  });

  socket.on('admin_remove_all_bots', () => {
    Object.keys(players).forEach(id => { if (players[id].isBot) delete players[id]; });
    broadcastAdminState();
  });

  socket.on('admin_kick_player', (playerId) => {
    if (players[playerId]) {
      const sockId = playerIdToSocket[playerId];
      if (sockId) io.to(sockId).emit('kicked');
      delete players[playerId];
      delete playerIdToSocket[playerId];
    }
    broadcastAdminState();
  });

  socket.on('admin_pause_game', () => {
    gameState.paused = !gameState.paused;
    io.emit('news_update', gameState.news);
    broadcastAdminState();
  });

  socket.on('admin_reset_session', () => {
    if (gameInterval) clearInterval(gameInterval);
    gameState = { running: false, paused: false, round: 1, sessionOver: false, roundSecondsLeft: ROUND_DURATION, tickSecondsLeft: TICK_SECONDS_BY_ROUND[1], stocks: [], news: 'Waiting for host to initialize the session...', starAssetId: null, roundStartPrices: {} };
    players = {};
    socketToPlayerId = {};
    playerIdToSocket = {};
    io.emit('session_reset');
    broadcastAdminState();
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`SANDRIX server running on port ${PORT}`));
