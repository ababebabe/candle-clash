# Candle Clash

**60-second LONG/SHORT duels. A verifiable-random event card every round can
multiply your win — or bust you.**

Built for **Solana Blitz v11 — "Play the Market: Entertainment Finance"**
with the MagicBlock stack: SolanaVrf for provably-fair card draws and an
Ephemeral Rollup session design for zero-fee, real-time rounds.

> **Demo honesty:** the playable web build in this repo runs a *simulated*
> SOL price and samples the card table locally (labelled DEMO in the UI).
> > The on-chain draw — request → oracle proof verified on-chain → callback —
> is **deployed on Solana devnet and executed for real** (see proof below).
> Play-money chips only; no real funds anywhere.

## Devnet proof (real MagicBlock VRF draw, 21 Dec 2026)

- Program: [`4wpQkFGbGhFeuwx1Ho1rkTBnNhTo2StPCdC3BPrmMcEi`](https://explorer.solana.com/address/4wpQkFGbGhFeuwx1Ho1rkTBnNhTo2StPCdC3BPrmMcEi?cluster=devnet)
- Deploy tx: [4tFfcvnZvDyT…](https://explorer.solana.com/tx/4tFfcvnZvDyTennC7kmuddSfHXvUvEmutJrVtqGe1PioEkB68Lc8XheTJ9AuoWk4EF9xENwogGsWcVvDhXxhRimq?cluster=devnet)
- Initialize session: [5oN544QYVvkd…](https://explorer.solana.com/tx/5oN544QYVvkdiQafUyoapJZ8YRxUodCpeVZzWb3vzUY6o2JDzVaVqMcVmCC5yy1MahpG1WiRYtbjw1rsjmNNP9vC?cluster=devnet)
- `request_card` (CPI into SolanaVrf): [2P143in6iyVP…](https://explorer.solana.com/tx/2P143in6iyVPuGWPYyeuyVVN9mkiUefWsjRZoHkjWwX1AtpzAnpxxYtUUsLAp3z6K7SH2DA2SE7LHvmLD78gwV6y?cluster=devnet)
- **VRF callback — proof verified on-chain, card drawn: Volatility Surge**:
  [3pYmFqCif73g…](https://explorer.solana.com/tx/3pYmFqCif73gqXaxYJGqQV5uajeQRKfNTYTTGg8fvisnNc4yR83yZq8mvncsy8Resj5qG4FDTkE99bY9Jxum2CkW?cluster=devnet)

## How to play (30 seconds to fun)

1. You start with **1,000 chips**. A match is **6 rounds × 10 seconds**.
2. Pick a stake (50–500) and smash **▲ LONG** or **▼ SHORT**.
3. A **market-event card** is drawn for the round:
   Calm Market · Bull Run · Bear Trap · Volatility Surge · Hedge Shield ·
   Sideways Chop · Black Swan · **Jackpot Candle (wins pay 5x)**.
4. Price moves at 25x leverage against your stake. The card multiplies
   gains and/or losses; you can never lose more than your stake (bust cap)
   or win more than 5x it.
5. Five bots trade the same tape on a live leaderboard; your rival's pick is
   shown each round. Win streaks of 3+ pay a +10% bonus.
6. Match end mints a **collectible result card** (common → legendary) from
   your net PnL and best streak. Rematch instantly.

Keyboard: `L` long, `S` short.

## Why MagicBlock is the game, not a sticker

- **SolanaVrf card draws** — the entire drama of Candle Clash is the card.
  If the house could reroll it, the game is rigged; with SolanaVrf the
  oracle's RFC 9381 proof is verified on-chain by the VRF program before
  the callback ever runs, and the callback only accepts the VRF program's
  identity PDA as signer. The card index is a pure function of the verified
  bytes (first 8 bytes LE → basis points of the weight table), implemented
  identically in Rust (`card_from_randomness`) and JS
  (`cardFromRandomness`) so any draw can be audited byte-for-byte.
- **Ephemeral Rollup sessions** — player state (bankroll, streak, rounds)
  lives in one PDA designed for delegation to an ER: rounds execute at
  rollup speed with zero fees, then commit back to Solana. Inside the ER
  the same VRF flow works by swapping `DEFAULT_QUEUE` for
  `DEFAULT_EPHEMERAL_QUEUE` — one address constraint, no code changes.
- **Entertainment finance, literally** — leveraged direction calls, bust
  risk, streaks and collectible result cards turn a price chart into a
  spectator sport, without real-money gambling mechanics.

## Run it

```bash
# Play (no build step, no dependencies)
python3 -m http.server 8080   # then open http://localhost:8080
# …or just open index.html in a browser.

# Game-logic tests (payout/bust caps, card distribution, streaks)
npm test                      # node --test, 15 tests

# On-chain: program is live on devnet (id above). Reproduce the draw with
# any devnet-funded keypair (kept outside the repo):
ANCHOR_WALLET=<devnet keypair outside repo> node client/devnet-draw.mjs
# Rebuild the program (Solana 3.1.9 / Rust 1.89, ephemeral-vrf-sdk 0.4.1):
#   cd programs/candle-clash && cargo build-sbf --tools-version v1.56 --arch v3
```

## Repo map

| Path | What |
| --- | --- |
| `index.html` | Playable game (canvas candle chart, bots, leaderboard, result card) |
| `game-logic.js` | Pure rules: card table, weighted draw, settle/bust math, streaks |
| `tests/game-logic.test.js` | 15 Node tests incl. 100k-draw distribution bounds |
| `programs/candle-clash/src/lib.rs` | Anchor program: session PDA, VRF request + verified callback, capped settlement |
| `client/devnet-draw.mjs` | Executed devnet flow (raw web3.js): initialize → request_card → verified callback |
| `client/devnet-client.ts` | Same flow via Anchor TS (needs generated IDL) |
| `SUBMISSION-COPYPASTE.md` | Blitz submission text, ready to paste |

## Status

- ✅ Playable end-to-end in the browser; logic tests 15/15.
- ✅ Anchor program compiled (`cargo build-sbf --tools-version v1.56
  --arch v3`, `ephemeral-vrf-sdk` 0.4.1 — 0.3.x is yanked on crates.io;
  scoped VRF identity callback via `#[vrf_callback]`) and **deployed to
  Solana devnet**; on-chain bytes verified against the uploaded `.so`
  (sha256 `3d3d8634…`).
- ✅ **Real VRF draw executed on devnet**: request → oracle fulfillment →
  `CallbackDrawCard` landed, drew **Volatility Surge** (txs above).
  Devnet program rent was fronted via a free devnet deploy lease
  (expires 4 Jan 2027); demo UI price/draw remain simulated + labelled.
- 🔜 Production: delegate session PDA to an ER, settle against the
  MagicBlock pricing oracle, mint result cards as collectibles.

## Screenshots (what judges see)

- **Cover:** neon candle chart mid-round, LONG/SHORT buttons, a flipped
  legendary Jackpot Candle card, live PnL and leaderboard — gameplay is
  readable in one glance.
- **Round:** entry-price dashed line on the chart, rival bot's pick, timer
  bar draining, streak flames in the HUD.
- **Result:** rarity-framed collectible card with net PnL, rank and best
  streak, one-click rematch.
