/**
 * Candle Clash — devnet client for the MagicBlock VRF card draw.
 *
 * Flow: initialize player PDA -> request_card (CPI into SolanaVrf) ->
 * poll player state until the verified callback lands last_card.
 * The same flow runs inside an Ephemeral Rollup by pointing the program
 * at DEFAULT_EPHEMERAL_QUEUE and delegating the player PDA.
 *
 * Prereqs: `anchor build` (generates target/idl/candle_clash.json),
 * program deployed to devnet, ANCHOR_WALLET pointing at a devnet-funded
 * keypair OUTSIDE this repo. No keys are read from the repo, ever.
 *
 * Status: written against the official quickstart pattern; not executed
 * in the Blitz build environment (no Solana/Anchor toolchain there).
 */
import * as anchor from "@coral-xyz/anchor";
import { Connection, PublicKey, SystemProgram } from "@solana/web3.js";
import * as fs from "fs";

// MagicBlock VRF oracle queue, base layer (devnet + mainnet).
// Ephemeral Rollup queue: 5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc
export const DEFAULT_QUEUE = new PublicKey(
  "Cuj97ggrhhidhbu39TijNVqE74xvKJ69gDervRUXAxGh"
);

const CARD_NAMES = [
  "Calm Market", "Bull Run", "Bear Trap", "Volatility Surge",
  "Hedge Shield", "Sideways Chop", "Black Swan", "Jackpot Candle",
];

async function main() {
  const rpc = process.env.SOLANA_RPC ?? "https://api.devnet.solana.com";
  const walletPath = process.env.ANCHOR_WALLET;
  if (!walletPath) throw new Error("Set ANCHOR_WALLET to a devnet keypair path (outside the repo)");
  const idlPath = process.env.IDL_PATH ?? "target/idl/candle_clash.json";
  const idl = JSON.parse(fs.readFileSync(idlPath, "utf8"));

  const keypair = anchor.web3.Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(fs.readFileSync(walletPath, "utf8")))
  );
  const provider = new anchor.AnchorProvider(
    new Connection(rpc, "confirmed"),
    new anchor.Wallet(keypair),
    { commitment: "confirmed" }
  );
  const program = new anchor.Program(idl, provider);
  const authority = keypair.publicKey;
  const [player] = PublicKey.findProgramAddressSync(
    [Buffer.from("player"), authority.toBuffer()],
    program.programId
  );

  // 1. Initialize session state (skip if it already exists).
  const existing = await provider.connection.getAccountInfo(player);
  if (!existing) {
    const sig = await program.methods
      .initialize()
      .accounts({ authority, player, systemProgram: SystemProgram.programId })
      .rpc();
    console.log("initialize tx:", sig);
  }

  // 2. Request the VRF card draw for this round.
  const clientSeed = Math.floor(Math.random() * 256);
  const reqSig = await program.methods
    .requestCard(clientSeed)
    .accounts({ payer: authority, player, authority, oracleQueue: DEFAULT_QUEUE })
    .rpc();
  console.log("request_card tx:", reqSig);

  // 3. Wait for the verified VRF callback to write last_card.
  for (let i = 0; i < 40; i++) {
    const state: any = await (program.account as any).playerState.fetch(player);
    if (!state.pendingCard && state.lastCard !== 255) {
      console.log(`VRF card drawn: ${CARD_NAMES[state.lastCard]} (id ${state.lastCard})`);
      console.log(`bankroll=${state.bankroll} streak=${state.streak} rounds=${state.rounds}`);
      return;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("VRF callback did not land within 20s — check oracle queue status");
}

main().catch((e) => { console.error(e); process.exit(1); });
