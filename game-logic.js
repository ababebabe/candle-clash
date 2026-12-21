/*
 * Candle Clash — pure game logic (no DOM, no chain).
 * Shared by the web UI (classic script) and the Node test suite.
 *
 * Money math is integer-chip based: every payout is floored to whole chips
 * and a position can never lose more than its stake (bust cap) or win more
 * than MAX_WIN_MULT x stake. The on-chain program mirrors the card table
 * and the bust cap; see programs/candle-clash/src/lib.rs.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.CandleClash = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var LEVERAGE = 25; // price move is amplified 25x against the stake
  var MAX_WIN_MULT = 5; // hard cap: pnl <= 5x stake
  var ROUND_SECONDS = 10;
  var MATCH_SECONDS = 60;
  var START_BANKROLL = 1000;

  /*
   * Market-event cards. In production the card index is drawn from MagicBlock
   * VRF randomness in the program callback; in the browser demo the same
   * weighted table is sampled locally and labelled DEMO.
   *  weight   : draw weight (table sums to 100)
   *  gainMult : multiplies positive PnL
   *  lossMult : multiplies negative PnL (before bust cap)
   *  shockPct : instant price shock applied at draw, in percent (signed)
   *  volMult  : price volatility multiplier for the round
   */
  var CARDS = [
    { id: 0, key: "calm",       name: "Calm Market",    rarity: "common",    weight: 30, gainMult: 1,   lossMult: 1,   shockPct: 0,    volMult: 1,   blurb: "Clean tape. Pure direction call." },
    { id: 1, key: "bull-run",   name: "Bull Run",       rarity: "common",    weight: 14, gainMult: 1.5, lossMult: 1,   shockPct: 0.6,  volMult: 1.4, blurb: "Green candles everywhere. Longs pay 1.5x." },
    { id: 2, key: "bear-trap",  name: "Bear Trap",      rarity: "common",    weight: 14, gainMult: 1.5, lossMult: 1,   shockPct: -0.6, volMult: 1.4, blurb: "Floor gives way. Shorts pay 1.5x." },
    { id: 3, key: "vol-surge",  name: "Volatility Surge", rarity: "rare",    weight: 12, gainMult: 2,   lossMult: 1.5, shockPct: 0,    volMult: 3,   blurb: "Price goes feral. Wins 2x, losses 1.5x." },
    { id: 4, key: "shield",     name: "Hedge Shield",   rarity: "rare",      weight: 10, gainMult: 1,   lossMult: 0.4, shockPct: 0,    volMult: 1,   blurb: "Hedged. Losses cut to 40%." },
    { id: 5, key: "sideways",   name: "Sideways Chop",  rarity: "rare",      weight: 8,  gainMult: 0.5, lossMult: 0.5, shockPct: 0,    volMult: 0.4, blurb: "Dead tape. Everything halved." },
    { id: 6, key: "black-swan", name: "Black Swan",     rarity: "epic",      weight: 7,  gainMult: 3,   lossMult: 2,   shockPct: 0,    volMult: 4,   blurb: "Chaos candle. Wins 3x, losses 2x. Bust risk!" },
    { id: 7, key: "jackpot",    name: "Jackpot Candle", rarity: "legendary", weight: 5,  gainMult: 5,   lossMult: 1,   shockPct: 0,    volMult: 1.6, blurb: "The golden candle. Wins pay 5x." },
  ];

  function totalWeight() {
    return CARDS.reduce(function (s, c) { return s + c.weight; }, 0);
  }

  /* Weighted draw. r must be in [0,1). Mirrors the on-chain table walk. */
  function drawCard(r) {
    if (!(r >= 0 && r < 1)) throw new RangeError("drawCard: r must be in [0,1)");
    var x = r * totalWeight();
    for (var i = 0; i < CARDS.length; i++) {
      if (x < CARDS[i].weight) return CARDS[i];
      x -= CARDS[i].weight;
    }
    return CARDS[CARDS.length - 1];
  }

  /* Map 32 VRF bytes to a card exactly like the Anchor callback does:
     first 8 bytes little-endian u64 -> basis points of the weight table. */
  function cardFromRandomness(bytes) {
    if (!bytes || bytes.length < 8) throw new RangeError("need >= 8 random bytes");
    var lo = 0;
    for (var i = 7; i >= 0; i--) lo = lo * 256 + bytes[i]; // exact below 2^53 for test vectors
    var bps = Math.floor(lo % 10000);
    return drawCard(bps / 10000);
  }

  /*
   * Settle one round.
   * direction: +1 LONG, -1 SHORT. Prices in any unit (ratio only).
   * Returns integer pnl chips, busted flag, and the pre-cap return.
   */
  function settleRound(opts) {
    var stake = opts.stake, direction = opts.direction;
    var entry = opts.entryPrice, exit = opts.exitPrice, card = opts.card;
    if (!(stake > 0)) throw new RangeError("stake must be > 0");
    if (direction !== 1 && direction !== -1) throw new RangeError("direction must be +1 or -1");
    if (!(entry > 0) || !(exit > 0)) throw new RangeError("prices must be > 0");
    if (!card) throw new RangeError("card required");

    var rawReturn = direction * (exit - entry) / entry; // signed, unleveraged
    var leveraged = rawReturn * LEVERAGE;
    var scaled = leveraged >= 0 ? leveraged * card.gainMult : leveraged * card.lossMult;
    var capped = Math.max(-1, Math.min(MAX_WIN_MULT, scaled)); // bust floor / win cap
    var pnl = Math.floor(stake * capped);
    if (pnl < -stake) pnl = -stake;
    return {
      pnl: pnl,
      busted: scaled <= -1,
      cappedWin: scaled >= MAX_WIN_MULT,
      rawReturnPct: rawReturn * 100,
      returnOnStake: capped,
    };
  }

  /* Streak bonus: from a 3-win streak, wins pay +10% (integer chips). */
  function applyStreakBonus(pnl, streakBefore) {
    if (pnl > 0 && streakBefore >= 2) return pnl + Math.floor(pnl * 0.1);
    return pnl;
  }

  function nextStreak(streakBefore, pnl) {
    if (pnl > 0) return streakBefore + 1;
    if (pnl < 0) return 0;
    return streakBefore;
  }

  /* Bot opponent: momentum-follower with noise. trendPct = recent move %. */
  function botDirection(rng, trendPct) {
    var pLong = 0.5 + Math.max(-0.3, Math.min(0.3, trendPct * 0.15));
    return rng() < pLong ? 1 : -1;
  }

  function botStake(rng, bankroll) {
    var options = [50, 100, 100, 250];
    var s = options[Math.floor(rng() * options.length)];
    return Math.min(s, Math.max(0, bankroll));
  }

  /* Collectible result-card rarity from match performance. */
  function resultRarity(netPnl, bestStreak) {
    if (netPnl >= 1500 || bestStreak >= 6) return "legendary";
    if (netPnl >= 750 || bestStreak >= 5) return "epic";
    if (netPnl >= 250 || bestStreak >= 4) return "rare";
    if (netPnl > 0) return "common";
    return "common";
  }

  /* Deterministic RNG for tests / bot sims (mulberry32). */
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  return {
    LEVERAGE: LEVERAGE,
    MAX_WIN_MULT: MAX_WIN_MULT,
    ROUND_SECONDS: ROUND_SECONDS,
    MATCH_SECONDS: MATCH_SECONDS,
    START_BANKROLL: START_BANKROLL,
    CARDS: CARDS,
    totalWeight: totalWeight,
    drawCard: drawCard,
    cardFromRandomness: cardFromRandomness,
    settleRound: settleRound,
    applyStreakBonus: applyStreakBonus,
    nextStreak: nextStreak,
    botDirection: botDirection,
    botStake: botStake,
    resultRarity: resultRarity,
    mulberry32: mulberry32,
  };
});
