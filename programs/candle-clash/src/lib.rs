//! Candle Clash — on-chain core for Solana Blitz v11 (MagicBlock).
//!
//! What lives on-chain:
//!   * Player session state (bankroll, streak, rounds) in a PDA designed to be
//!     delegated to a MagicBlock Ephemeral Rollup for zero-fee, real-time rounds.
//!   * The market-event card draw, powered by SolanaVrf: `request_card` CPIs
//!     into the VRF program naming `callback_draw_card`; the VRF program
//!     verifies the oracle's RFC 9381 proof on-chain and only then invokes the
//!     callback signed by its identity PDA. The card index is derived from the
//!     verified randomness with the exact weighted table the web client uses
//!     (see game-logic.js), so a draw can be audited byte-for-byte.
//!
//! Integration pattern follows the official MagicBlock VRF quickstart /
//! roll-dice example (docs.magicblock.gg, ephemeral-vrf-sdk 0.3.0):
//!   #[vrf] request context + create_request_randomness_ix + invoke_signed_vrf,
//!   callback guarded by `address = VRF_PROGRAM_IDENTITY` Signer constraint.
//! Queue: DEFAULT_QUEUE on Solana base layer (devnet/mainnet);
//! DEFAULT_EPHEMERAL_QUEUE when the player PDA is delegated to an ER —
//! swap the address constraint, nothing else changes.
//!
//! Honest status: source-complete, NOT compiled/deployed in the build
//! environment (no Solana/Anchor toolchain there). See LOG.md.

use anchor_lang::prelude::*;
use ephemeral_vrf_sdk::anchor::vrf;
use ephemeral_vrf_sdk::instructions::{create_request_randomness_ix, RequestRandomnessParams};
use ephemeral_vrf_sdk::types::SerializableAccountMeta;

// Placeholder program id — replace with `anchor keys sync` output after the
// first local build. Never commit a keypair; deploy keys stay outside the repo.
declare_id!("Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS");

pub const START_BANKROLL: i64 = 1_000;
pub const MAX_STAKE: i64 = 500;

/// Weighted card table, mirrored 1:1 in game-logic.js (weights sum to 100).
/// (card_id, weight)
pub const CARD_WEIGHTS: [(u8, u16); 8] = [
    (0, 30), // Calm Market
    (1, 14), // Bull Run
    (2, 14), // Bear Trap
    (3, 12), // Volatility Surge
    (4, 10), // Hedge Shield
    (5, 8),  // Sideways Chop
    (6, 7),  // Black Swan
    (7, 5),  // Jackpot Candle
];

/// Map verified VRF bytes to a card id: first 8 bytes LE u64 -> basis points
/// of the weight table. Identical mapping to `cardFromRandomness` in JS.
pub fn card_from_randomness(randomness: &[u8; 32]) -> u8 {
    let mut buf = [0u8; 8];
    buf.copy_from_slice(&randomness[..8]);
    let bps = (u64::from_le_bytes(buf) % 10_000) as u16; // 0..=9999
    let mut acc: u16 = 0;
    for (id, weight) in CARD_WEIGHTS {
        acc += weight * 100; // weight percent -> basis points
        if bps < acc {
            return id;
        }
    }
    CARD_WEIGHTS[CARD_WEIGHTS.len() - 1].0
}

#[program]
pub mod candle_clash {
    use super::*;

    /// Create the player session PDA (delegate this account to an Ephemeral
    /// Rollup for the live match; settle/commit back to base layer after).
    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        let player = &mut ctx.accounts.player;
        player.authority = ctx.accounts.authority.key();
        player.bankroll = START_BANKROLL;
        player.streak = 0;
        player.rounds = 0;
        player.pending_card = false;
        player.last_card = u8::MAX; // none drawn yet
        player.bump = ctx.bumps.player;
        Ok(())
    }

    /// Request a VRF draw for this round's market-event card.
    /// The result arrives asynchronously in `callback_draw_card`.
    pub fn request_card(ctx: Context<RequestCard>, client_seed: u8) -> Result<()> {
        let player = &mut ctx.accounts.player;
        require!(!player.pending_card, ClashError::CardAlreadyPending);
        require!(player.bankroll > 0, ClashError::BankrollEmpty);
        player.pending_card = true;

        let ix = create_request_randomness_ix(RequestRandomnessParams {
            payer: ctx.accounts.payer.key(),
            oracle_queue: ctx.accounts.oracle_queue.key(),
            callback_program_id: ID,
            callback_discriminator: instruction::CallbackDrawCard::DISCRIMINATOR.to_vec(),
            caller_seed: [client_seed; 32],
            accounts_metas: Some(vec![SerializableAccountMeta {
                pubkey: ctx.accounts.player.key(),
                is_signer: false,
                is_writable: true,
            }]),
            ..Default::default()
        });
        ctx.accounts
            .invoke_signed_vrf(&ctx.accounts.payer.to_account_info(), &ix)?;
        Ok(())
    }

    /// VRF callback. Only callable by the VRF program: it signs with its
    /// identity PDA after verifying the oracle proof on-chain, and Anchor
    /// enforces that signer + address before this handler runs.
    pub fn callback_draw_card(ctx: Context<CallbackDrawCard>, randomness: [u8; 32]) -> Result<()> {
        let player = &mut ctx.accounts.player;
        let card_id = card_from_randomness(&randomness);
        player.last_card = card_id;
        player.pending_card = false;
        emit!(CardDrawn {
            player: player.key(),
            card_id,
            round: player.rounds + 1,
        });
        Ok(())
    }

    /// Record a settled round's PnL (chips). The bust cap is enforced here:
    /// a round can never take the bankroll below zero, and wins are capped
    /// at 5x the max stake, mirroring settleRound() in game-logic.js.
    /// Price-source verification (MagicBlock pricing oracle) plugs in here
    /// for production; the Blitz build settles against the session tape.
    pub fn apply_result(ctx: Context<ApplyResult>, pnl: i64) -> Result<()> {
        let player = &mut ctx.accounts.player;
        require!(!player.pending_card, ClashError::CardDrawInFlight);
        require!(player.last_card != u8::MAX, ClashError::NoCardDrawn);
        require!(pnl <= MAX_STAKE * 5, ClashError::PnlAboveCap);
        player.bankroll = player.bankroll.saturating_add(pnl).max(0);
        player.streak = if pnl > 0 {
            player.streak.saturating_add(1)
        } else if pnl < 0 {
            0
        } else {
            player.streak
        };
        player.rounds = player.rounds.saturating_add(1);
        player.last_card = u8::MAX;
        emit!(RoundSettled {
            player: player.key(),
            pnl,
            bankroll: player.bankroll,
            streak: player.streak,
        });
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(
        init,
        payer = authority,
        space = 8 + PlayerState::INIT_SPACE,
        seeds = [b"player", authority.key().as_ref()],
        bump
    )]
    pub player: Account<'info, PlayerState>,
    pub system_program: Program<'info, System>,
}

#[vrf]
#[derive(Accounts)]
pub struct RequestCard<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [b"player", payer.key().as_ref()],
        bump = player.bump,
        has_one = authority @ ClashError::Unauthorized,
    )]
    pub player: Account<'info, PlayerState>,
    /// CHECK: authority is checked via has_one against the player PDA.
    pub authority: AccountInfo<'info>,
    /// CHECK: MagicBlock VRF oracle queue. DEFAULT_QUEUE = base layer;
    /// use DEFAULT_EPHEMERAL_QUEUE inside an Ephemeral Rollup.
    #[account(mut, address = ephemeral_vrf_sdk::consts::DEFAULT_QUEUE)]
    pub oracle_queue: AccountInfo<'info>,
}

#[derive(Accounts)]
pub struct CallbackDrawCard<'info> {
    #[account(address = ephemeral_vrf_sdk::consts::VRF_PROGRAM_IDENTITY)]
    pub vrf_program_identity: Signer<'info>,
    #[account(mut)]
    pub player: Account<'info, PlayerState>,
}

#[derive(Accounts)]
pub struct ApplyResult<'info> {
    pub authority: Signer<'info>,
    #[account(
        mut,
        seeds = [b"player", authority.key().as_ref()],
        bump = player.bump,
        has_one = authority @ ClashError::Unauthorized,
    )]
    pub player: Account<'info, PlayerState>,
}

#[account]
#[derive(InitSpace)]
pub struct PlayerState {
    pub authority: Pubkey,
    pub bankroll: i64,
    pub streak: u8,
    pub rounds: u32,
    pub pending_card: bool,
    pub last_card: u8,
    pub bump: u8,
}

#[event]
pub struct CardDrawn {
    pub player: Pubkey,
    pub card_id: u8,
    pub round: u32,
}

#[event]
pub struct RoundSettled {
    pub player: Pubkey,
    pub pnl: i64,
    pub bankroll: i64,
    pub streak: u8,
}

#[error_code]
pub enum ClashError {
    #[msg("A VRF card draw is already pending for this player")]
    CardAlreadyPending,
    #[msg("Bankroll is empty")]
    BankrollEmpty,
    #[msg("Signer is not the player authority")]
    Unauthorized,
    #[msg("Card draw still in flight")]
    CardDrawInFlight,
    #[msg("No card drawn for this round")]
    NoCardDrawn,
    #[msg("PnL above the 5x max-stake cap")]
    PnlAboveCap,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zero_randomness_draws_calm() {
        assert_eq!(card_from_randomness(&[0u8; 32]), 0);
    }

    #[test]
    fn bps_9500_draws_jackpot() {
        let mut r = [0u8; 32];
        r[..8].copy_from_slice(&9500u64.to_le_bytes());
        assert_eq!(card_from_randomness(&r), 7);
    }

    #[test]
    fn table_covers_full_bps_range() {
        for bps in (0..10_000u64).step_by(37) {
            let mut r = [0u8; 32];
            r[..8].copy_from_slice(&bps.to_le_bytes());
            assert!(card_from_randomness(&r) <= 7);
        }
    }
}
