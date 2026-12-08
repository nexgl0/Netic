use serde::{Deserialize, Serialize};

pub const JITTER_DEADBAND_BPS: f64 = 0.2;
pub const WIN_FEE_RATE: f64 = 0.02;
pub const BUILDER_FEE_RATE: f64 = 0.005;
pub const HARD_BUST_BUFFER_BPS: f64 = 5.0;
pub const MINT_RATE_PER_DOLLAR: f64 = 1.101e-9;
pub const INSOLVENCY_RAMP_SECONDS: f64 = 3.0 * 24.0 * 3600.0;

#[allow(clippy::upper_case_acronyms)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum MarketSymbol {
    BTC,
    ETH,
}

impl MarketSymbol {
    pub fn from_market_id(id: u32) -> Option<Self> {
        match id {
            0 => Some(Self::BTC),
            1 => Some(Self::ETH),
            _ => None,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::BTC => "BTC",
            Self::ETH => "ETH",
        }
    }

    pub fn position_multiplier(&self) -> f64 {
        match self {
            Self::BTC => 814.598,
            Self::ETH => 483.979,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PayoutCurveMode {
    #[serde(rename = "standard")]
    Standard,
    #[serde(rename = "off-hours")]
    OffHours,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseSimulationInput {
    pub market: MarketSymbol,
    pub is_long: bool,
    pub entry_price: f64,
    pub exit_price: f64,
    pub margin_usd: f64,
    pub leverage: f64,
    #[serde(default = "default_curve")]
    pub curve_mode: PayoutCurveMode,
    #[serde(default = "default_true")]
    pub use_builder_code: bool,
    #[serde(default = "default_true")]
    pub queue_empty: bool,
}

fn default_curve() -> PayoutCurveMode {
    PayoutCurveMode::Standard
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseSimulationResult {
    pub is_win: bool,
    pub notional_usd: f64,
    pub price_move_bps: f64,
    pub raw_pnl_usd: f64,
    pub post_deadband_gain_usd: f64,
    pub impact_keep_ratio: f64,
    pub holdback_ratio: f64,
    pub effective_keep_ratio_before_fees: f64,
    pub gain_after_impact_usd: f64,
    pub protocol_fee_usd: f64,
    pub builder_fee_usd: f64,
    pub net_trader_pnl_usd: f64,
    pub paper_mint_basis_usd: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiquidationMetrics {
    pub notional_usd: f64,
    pub zero_equity_price: f64,
    pub bust_price: f64,
    pub bust_distance_pct: f64,
    pub buffer_share_of_margin_pct: f64,
    pub recommended_safe_sl_price: f64,
    pub salvageable_equity_just_before_bust_usd: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaperMintResult {
    pub insolvency_multiplier: f64,
    pub effective_basis_usd: f64,
    pub minted_paper: f64,
}

fn holdback_factor(move_bps: f64, curve: PayoutCurveMode) -> f64 {
    let (low, high, max_dip) = match curve {
        PayoutCurveMode::Standard => (0.75, 6.0, 0.08),
        PayoutCurveMode::OffHours => (0.30, 10.0, 0.22),
    };
    if move_bps <= low || move_bps >= high {
        return 1.0;
    }
    let t = (move_bps - low) / (high - low);
    let bump = (std::f64::consts::PI * t).sin().powi(2);
    1.0 - max_dip * bump
}

/// Exact Papertrade Contract Set 2 asymmetric impact PnL model.
pub fn simulate_papertrade_close(input: &CloseSimulationInput) -> CloseSimulationResult {
    let notional_usd = input.margin_usd * input.leverage;
    let delta = if input.is_long {
        input.exit_price - input.entry_price
    } else {
        input.entry_price - input.exit_price
    };

    let raw_move_ratio = if input.entry_price > 0.0 {
        delta / input.entry_price
    } else {
        0.0
    };
    let price_move_bps = raw_move_ratio.abs() * 10_000.0;
    let raw_pnl_usd = notional_usd * raw_move_ratio;

    if raw_pnl_usd <= 0.0 {
        let clamped_loss = (-raw_pnl_usd).min(input.margin_usd);
        let lp_fee = if input.queue_empty {
            clamped_loss * WIN_FEE_RATE
        } else {
            0.0
        };
        let builder_lp_cut = if input.queue_empty && input.use_builder_code {
            clamped_loss * BUILDER_FEE_RATE
        } else {
            0.0
        };
        let mint_basis = (clamped_loss - builder_lp_cut).max(0.0);

        return CloseSimulationResult {
            is_win: false,
            notional_usd,
            price_move_bps,
            raw_pnl_usd,
            post_deadband_gain_usd: 0.0,
            impact_keep_ratio: 1.0,
            holdback_ratio: 1.0,
            effective_keep_ratio_before_fees: 1.0,
            gain_after_impact_usd: 0.0,
            protocol_fee_usd: lp_fee,
            builder_fee_usd: builder_lp_cut,
            net_trader_pnl_usd: -clamped_loss,
            paper_mint_basis_usd: mint_basis,
        };
    }

    // Winning close: apply 0.2 bps jitter deadband
    let deadband_price = input.entry_price * (JITTER_DEADBAND_BPS / 10_000.0);
    let effective_delta = (delta - deadband_price).max(0.0);
    let post_deadband_gain_usd = if input.entry_price > 0.0 {
        notional_usd * (effective_delta / input.entry_price)
    } else {
        0.0
    };

    if post_deadband_gain_usd <= 0.0 {
        return CloseSimulationResult {
            is_win: true,
            notional_usd,
            price_move_bps,
            raw_pnl_usd,
            post_deadband_gain_usd: 0.0,
            impact_keep_ratio: 0.0,
            holdback_ratio: 1.0,
            effective_keep_ratio_before_fees: 0.0,
            gain_after_impact_usd: 0.0,
            protocol_fee_usd: 0.0,
            builder_fee_usd: 0.0,
            net_trader_pnl_usd: 0.0,
            paper_mint_basis_usd: 0.0,
        };
    }

    let eff_move_ratio = effective_delta / input.entry_price;
    let base_rate = 0.1_f64;
    let rate_multiplier = 15_000.0_f64;
    let ref_notional = 100_000.0_f64;
    let pos_mult = input.market.position_multiplier();

    let rate = base_rate + rate_multiplier * eff_move_ratio;
    let impact_denom = 1.0 + (notional_usd / ref_notional).sqrt() / (pos_mult * eff_move_ratio * rate);
    let impact_keep_ratio = (1.0 / impact_denom).clamp(0.0, 1.0);
    let holdback_ratio = holdback_factor(price_move_bps, input.curve_mode);
    let effective_keep_ratio_before_fees = impact_keep_ratio * holdback_ratio;

    let gain_after_impact_usd = post_deadband_gain_usd * effective_keep_ratio_before_fees;
    let protocol_fee_usd = gain_after_impact_usd * WIN_FEE_RATE;
    let builder_fee_usd = if input.use_builder_code {
        gain_after_impact_usd * BUILDER_FEE_RATE
    } else {
        0.0
    };
    let net_trader_pnl_usd = (gain_after_impact_usd - protocol_fee_usd - builder_fee_usd).max(0.0);

    CloseSimulationResult {
        is_win: true,
        notional_usd,
        price_move_bps,
        raw_pnl_usd,
        post_deadband_gain_usd,
        impact_keep_ratio,
        holdback_ratio,
        effective_keep_ratio_before_fees,
        gain_after_impact_usd,
        protocol_fee_usd,
        builder_fee_usd,
        net_trader_pnl_usd,
        paper_mint_basis_usd: 0.0,
    }
}

/// Computes Papertrade Contract Set 2 hard-bust price (~5 bps buffer) and Safe-SL outside bust.
pub fn compute_liquidation_metrics(
    entry_price: f64,
    is_long: bool,
    margin_usd: f64,
    leverage: f64,
) -> LiquidationMetrics {
    let notional_usd = margin_usd * leverage;
    let zero_equity_move = if leverage > 0.0 { 1.0 / leverage } else { 0.0 };
    let buffer_ratio = HARD_BUST_BUFFER_BPS / 10_000.0;
    let bust_move_ratio = (zero_equity_move - buffer_ratio).max(0.000_52);
    let safe_sl_move_ratio = (bust_move_ratio * 0.85).max(0.000_2);

    let (zero_equity_price, bust_price, recommended_safe_sl_price) = if is_long {
        (
            entry_price * (1.0 - zero_equity_move),
            entry_price * (1.0 - bust_move_ratio),
            entry_price * (1.0 - safe_sl_move_ratio),
        )
    } else {
        (
            entry_price * (1.0 + zero_equity_move),
            entry_price * (1.0 + bust_move_ratio),
            entry_price * (1.0 + safe_sl_move_ratio),
        )
    };

    let salvageable = (margin_usd * (1.0 - bust_move_ratio * leverage)).max(0.0);
    let buffer_share = ((buffer_ratio * leverage) * 100.0).clamp(0.0, 100.0);

    LiquidationMetrics {
        notional_usd,
        zero_equity_price,
        bust_price,
        bust_distance_pct: bust_move_ratio * 100.0,
        buffer_share_of_margin_pct: buffer_share,
        recommended_safe_sl_price,
        salvageable_equity_just_before_bust_usd: salvageable,
    }
}

/// Computes $PAPER minted on an eligible loss with up-to-5x insolvency refill bonus.
pub fn compute_paper_mint(
    current_supply: f64,
    loss_basis_usd: f64,
    tracked_lp_usd_before: f64,
    insolvent_duration_seconds: f64,
) -> PaperMintResult {
    if loss_basis_usd <= 0.0 || current_supply <= 0.0 {
        return PaperMintResult {
            insolvency_multiplier: 1.0,
            effective_basis_usd: 0.0,
            minted_paper: 0.0,
        };
    }

    let u = (insolvent_duration_seconds / INSOLVENCY_RAMP_SECONDS).clamp(0.0, 1.0);
    let m = if tracked_lp_usd_before < 0.0 {
        1.0 + 4.0 * u * (2.0 - u)
    } else {
        1.0
    };

    let underwater_part = if tracked_lp_usd_before < 0.0 {
        loss_basis_usd.min(-tracked_lp_usd_before)
    } else {
        0.0
    };
    let above_water_part = (loss_basis_usd - underwater_part).max(0.0);
    let effective_basis_usd = underwater_part * m + above_water_part;
    let minted_paper = current_supply * ((MINT_RATE_PER_DOLLAR * effective_basis_usd).exp() - 1.0);

    PaperMintResult {
        insolvency_multiplier: m,
        effective_basis_usd,
        minted_paper,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zeroes_gains_inside_deadband() {
        let res = simulate_papertrade_close(&CloseSimulationInput {
            market: MarketSymbol::BTC,
            is_long: true,
            entry_price: 100_000.0,
            exit_price: 100_001.5, // 0.15 bps < 0.2 bps
            margin_usd: 1_000.0,
            leverage: 100.0,
            curve_mode: PayoutCurveMode::Standard,
            use_builder_code: true,
            queue_empty: true,
        });
        assert!(res.is_win);
        assert_eq!(res.net_trader_pnl_usd, 0.0);
    }

    #[test]
    fn off_hours_holdback_stronger_than_standard() {
        let std_res = simulate_papertrade_close(&CloseSimulationInput {
            market: MarketSymbol::BTC,
            is_long: true,
            entry_price: 100_000.0,
            exit_price: 100_040.0, // 4 bps
            margin_usd: 1_000.0,
            leverage: 100.0,
            curve_mode: PayoutCurveMode::Standard,
            use_builder_code: true,
            queue_empty: true,
        });
        let off_res = simulate_papertrade_close(&CloseSimulationInput {
            market: MarketSymbol::BTC,
            is_long: true,
            entry_price: 100_000.0,
            exit_price: 100_040.0,
            margin_usd: 1_000.0,
            leverage: 100.0,
            curve_mode: PayoutCurveMode::OffHours,
            use_builder_code: true,
            queue_empty: true,
        });
        assert!(off_res.net_trader_pnl_usd < std_res.net_trader_pnl_usd);
    }

    #[test]
    fn high_leverage_bust_distance_and_safe_sl() {
        let liq = compute_liquidation_metrics(100_000.0, true, 100.0, 1000.0);
        assert!((liq.bust_distance_pct - 0.052).abs() < 0.005);
        assert!(liq.recommended_safe_sl_price > liq.bust_price);
        assert!(liq.salvageable_equity_just_before_bust_usd > 40.0);
    }

    #[test]
    fn insolvency_mint_bonus_ramps_to_5x() {
        let full_bonus = compute_paper_mint(10_000_000.0, 100_000.0, -500_000.0, INSOLVENCY_RAMP_SECONDS);
        assert!((full_bonus.insolvency_multiplier - 5.0).abs() < 1e-6);
        assert!((full_bonus.effective_basis_usd - 500_000.0).abs() < 1e-3);
        assert!(full_bonus.minted_paper > 5_000.0);
    }
}
