"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const G = require("../game-logic.js");

const card = (key) => G.CARDS.find((c) => c.key === key);

test("card table weights sum to 100", () => {
  assert.equal(G.totalWeight(), 100);
  assert.equal(G.CARDS.length, 8);
});

test("drawCard respects weight boundaries", () => {
  assert.equal(G.drawCard(0).key, "calm");
  assert.equal(G.drawCard(0.2999).key, "calm");
  assert.equal(G.drawCard(0.31).key, "bull-run");
  assert.equal(G.drawCard(0.45).key, "bear-trap");
  assert.equal(G.drawCard(0.59).key, "vol-surge");
  assert.equal(G.drawCard(0.71).key, "shield");
  assert.equal(G.drawCard(0.81).key, "sideways");
  assert.equal(G.drawCard(0.89).key, "black-swan");
  assert.equal(G.drawCard(0.96).key, "jackpot");
  assert.equal(G.drawCard(0.9999).key, "jackpot");
  assert.throws(() => G.drawCard(1), RangeError);
  assert.throws(() => G.drawCard(-0.1), RangeError);
});

test("card draw distribution within bounds (seeded, 100k draws)", () => {
  const rng = G.mulberry32(20261221);
  const counts = new Map(G.CARDS.map((c) => [c.key, 0]));
  const N = 100000;
  for (let i = 0; i < N; i++) {
    const c = G.drawCard(rng());
    counts.set(c.key, counts.get(c.key) + 1);
  }
  for (const c of G.CARDS) {
    const observed = counts.get(c.key) / N;
    const expected = c.weight / 100;
    // +/- 1.5pp is >9 sigma at N=100k for every weight in the table.
    assert.ok(Math.abs(observed - expected) < 0.015,
      `${c.key}: observed ${observed.toFixed(4)} vs expected ${expected}`);
  }
});

test("cardFromRandomness maps bytes like the on-chain callback", () => {
  // u64 LE value 0 -> bps 0 -> calm
  assert.equal(G.cardFromRandomness(new Uint8Array(32)).key, "calm");
  // value 9500 -> bps 9500 -> jackpot band [9500,10000)
  const b = new Uint8Array(32); b[0] = 9500 & 0xff; b[1] = 9500 >> 8;
  assert.equal(G.cardFromRandomness(b).key, "jackpot");
  assert.throws(() => G.cardFromRandomness(new Uint8Array(4)), RangeError);
});

test("LONG win: +1% move, calm card, 25x leverage", () => {
  const r = G.settleRound({ stake: 100, direction: 1, entryPrice: 200, exitPrice: 202, card: card("calm") });
  assert.equal(r.pnl, 25); // 1% * 25 = 25% of stake
  assert.equal(r.busted, false);
});

test("SHORT win on down move, loss on up move", () => {
  const win = G.settleRound({ stake: 100, direction: -1, entryPrice: 200, exitPrice: 198, card: card("calm") });
  assert.equal(win.pnl, 25);
  const loss = G.settleRound({ stake: 100, direction: -1, entryPrice: 200, exitPrice: 202, card: card("calm") });
  assert.equal(loss.pnl, -25);
});

test("bust cap: loss never exceeds stake", () => {
  // -10% move long = -250% leveraged -> capped at -100%
  const r = G.settleRound({ stake: 250, direction: 1, entryPrice: 200, exitPrice: 180, card: card("black-swan") });
  assert.equal(r.pnl, -250);
  assert.equal(r.busted, true);
});

test("win cap: pnl never exceeds 5x stake", () => {
  const r = G.settleRound({ stake: 100, direction: 1, entryPrice: 100, exitPrice: 130, card: card("jackpot") });
  assert.equal(r.pnl, 500);
  assert.equal(r.cappedWin, true);
});

test("card multipliers: jackpot 5x gains, shield cuts losses", () => {
  const base = { stake: 100, direction: 1, entryPrice: 200, exitPrice: 201 }; // +0.5%
  assert.equal(G.settleRound({ ...base, card: card("calm") }).pnl, 12); // floor(12.5)
  assert.equal(G.settleRound({ ...base, card: card("jackpot") }).pnl, 62); // floor(62.5)
  const down = { stake: 100, direction: 1, entryPrice: 200, exitPrice: 199 }; // -0.5%
  assert.equal(G.settleRound({ ...down, card: card("calm") }).pnl, -13); // floor(-12.5)
  assert.equal(G.settleRound({ ...down, card: card("shield") }).pnl, -5); // -12.5*0.4
});

test("flat price settles to zero", () => {
  const r = G.settleRound({ stake: 100, direction: 1, entryPrice: 200, exitPrice: 200, card: card("vol-surge") });
  assert.equal(r.pnl, 0);
  assert.equal(r.busted, false);
});

test("settleRound validates inputs", () => {
  assert.throws(() => G.settleRound({ stake: 0, direction: 1, entryPrice: 1, exitPrice: 1, card: card("calm") }), RangeError);
  assert.throws(() => G.settleRound({ stake: 10, direction: 0, entryPrice: 1, exitPrice: 1, card: card("calm") }), RangeError);
  assert.throws(() => G.settleRound({ stake: 10, direction: 1, entryPrice: 0, exitPrice: 1, card: card("calm") }), RangeError);
});

test("streak bonus from third consecutive win", () => {
  assert.equal(G.applyStreakBonus(100, 0), 100);
  assert.equal(G.applyStreakBonus(100, 1), 100);
  assert.equal(G.applyStreakBonus(100, 2), 110);
  assert.equal(G.applyStreakBonus(-100, 5), -100); // never softens losses
  assert.equal(G.nextStreak(2, 50), 3);
  assert.equal(G.nextStreak(2, -50), 0);
  assert.equal(G.nextStreak(2, 0), 2);
});

test("bot stake never exceeds bankroll", () => {
  const rng = G.mulberry32(7);
  for (let i = 0; i < 1000; i++) {
    const s = G.botStake(rng, 80);
    assert.ok(s >= 0 && s <= 80);
  }
  assert.equal(G.botStake(rng, 0), 0);
});

test("result rarity thresholds", () => {
  assert.equal(G.resultRarity(2000, 0), "legendary");
  assert.equal(G.resultRarity(0, 6), "legendary");
  assert.equal(G.resultRarity(800, 0), "epic");
  assert.equal(G.resultRarity(300, 0), "rare");
  assert.equal(G.resultRarity(10, 1), "common");
  assert.equal(G.resultRarity(-500, 0), "common");
});

test("full-match simulation stays solvent-bounded (seeded)", () => {
  const rng = G.mulberry32(42);
  let bankroll = G.START_BANKROLL, streak = 0;
  for (let round = 0; round < 6; round++) {
    const stake = Math.min(100, bankroll);
    if (stake <= 0) break;
    const entry = 200;
    const move = (rng() - 0.5) * 0.04; // +/-2%
    const r = G.settleRound({ stake, direction: rng() < 0.5 ? 1 : -1, entryPrice: entry, exitPrice: entry * (1 + move), card: G.drawCard(rng()) });
    const pnl = G.applyStreakBonus(r.pnl, streak);
    streak = G.nextStreak(streak, pnl);
    bankroll += pnl;
    assert.ok(bankroll >= 0, "bankroll never negative");
  }
});
