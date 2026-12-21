/**
 * Candle Clash — devnet VRF draw, raw @solana/web3.js (no IDL needed).
 * initialize player PDA -> request_card -> poll until verified callback
 * writes last_card. Keypair path from ANCHOR_WALLET (outside repo).
 */
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";
import { createHash } from "crypto";
import * as fs from "fs";

const PROGRAM_ID = new PublicKey(process.env.PROGRAM_ID ?? "4wpQkFGbGhFeuwx1Ho1rkTBnNhTo2StPCdC3BPrmMcEi");
const DEFAULT_QUEUE = new PublicKey("Cuj97ggrhhidhbu39TijNVqE74xvKJ69gDervRUXAxGh");
const VRF_PROGRAM = new PublicKey("Vrf1RNUjXmQGjmQrQLvJHs9SNkvDJEsRVFPkfSQUwGz");
const SLOT_HASHES = new PublicKey("SysvarS1otHashes111111111111111111111111111");
const CARD_NAMES = ["Calm Market","Bull Run","Bear Trap","Volatility Surge","Hedge Shield","Sideways Chop","Black Swan","Jackpot Candle"];
const disc = (name) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
// HTTP polling confirm (websocket confirm is unreliable behind some proxies)
async function sendAndPoll(conn, tx, signers) {
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash; tx.feePayer = signers[0].publicKey;
  tx.sign(...signers);
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false });
  for (let i = 0; i < 60; i++) {
    const st = (await conn.getSignatureStatuses([sig])).value[0];
    if (st?.err) throw new Error(`tx ${sig} failed: ${JSON.stringify(st.err)}`);
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return sig;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`tx ${sig} not confirmed in 60s`);
}

async function main() {
  const rpc = process.env.SOLANA_RPC ?? "https://api.devnet.solana.com";
  const walletPath = process.env.ANCHOR_WALLET;
  if (!walletPath) throw new Error("Set ANCHOR_WALLET to a devnet keypair path (outside the repo)");
  const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(walletPath, "utf8"))));
  const conn = new Connection(rpc, "confirmed");
  const [player] = PublicKey.findProgramAddressSync([Buffer.from("player"), payer.publicKey.toBuffer()], PROGRAM_ID);
  const [programIdentity] = PublicKey.findProgramAddressSync([Buffer.from("identity")], PROGRAM_ID);
  console.log("payer", payer.publicKey.toBase58(), "player PDA", player.toBase58());
  console.log("balance SOL", (await conn.getBalance(payer.publicKey)) / 1e9);

  if (!(await conn.getAccountInfo(player))) {
    const ix = new TransactionInstruction({
      programId: PROGRAM_ID, data: disc("initialize"),
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: player, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
    });
    console.log("initialize tx:", await sendAndPoll(conn, new Transaction().add(ix), [payer]));
  } else console.log("player PDA already initialized");

  const seed = Math.floor(Math.random() * 256);
  const reqIx = new TransactionInstruction({
    programId: PROGRAM_ID, data: Buffer.concat([disc("request_card"), Buffer.from([seed])]),
    keys: [
      { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      { pubkey: player, isSigner: false, isWritable: true },
      { pubkey: payer.publicKey, isSigner: false, isWritable: false },
      { pubkey: DEFAULT_QUEUE, isSigner: false, isWritable: true },
      { pubkey: programIdentity, isSigner: false, isWritable: false },
      { pubkey: VRF_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: SLOT_HASHES, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
  });
  const reqSig = await sendAndPoll(conn, new Transaction().add(reqIx), [payer]);
  console.log("request_card tx:", reqSig);
  console.log("explorer:", `https://explorer.solana.com/tx/${reqSig}?cluster=devnet`);

  // PlayerState layout: 8 disc + 32 authority + 8 bankroll i64 + 1 streak
  // + 4 rounds u32 + 1 pending + 1 last_card + 1 bump
  for (let i = 0; i < 120; i++) {
    const info = await conn.getAccountInfo(player);
    const d = info.data;
    const bankroll = Number(d.readBigInt64LE(40));
    const streak = d[48], rounds = d.readUInt32LE(49), pending = d[53] !== 0, lastCard = d[54];
    if (!pending && lastCard !== 255) {
      console.log(`VRF card drawn: ${CARD_NAMES[lastCard]} (id ${lastCard}) bankroll=${bankroll} streak=${streak} rounds=${rounds}`);
      const sigs = await conn.getSignaturesForAddress(player, { limit: 5 });
      console.log("recent player-PDA signatures:", sigs.map((s) => s.signature).join(" "));
      return;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("VRF callback did not land within 120s");
}
main().catch((e) => { console.error(e); process.exit(1); });
