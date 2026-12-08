import { useState } from "react";
import { CHAINS, PAPERTRADE_MAINNET_CONTRACTS } from "@epb/sdk";
import { getDeployedElysiumAddresses } from "../lib/elysiumContracts";

type DocsSection = "basic" | "mechanics" | "reference";

interface FaqItem {
  q: string;
  a: string;
}

const FAQ_ITEMS: FaqItem[] = [
  {
    q: "Is Netic custodial? Can Netic ever move or withdraw my funds?",
    a: "No. Netic is 100% non-custodial. Your trading funds on Papertrade remain bound to your own wallet address. The Session Key you sign is strictly scoped to opening and closing positions—by smart contract design, it can never withdraw funds or touch $PAPER staking."
  },
  {
    q: "Why does Netic Fast-Bridge take ~4 seconds while the canonical Elysium bridge takes 1–5.5 days?",
    a: "Elysium is an Arbitrum Orbit L2 with an optimistic withdrawal challenge period (1–5.5 days) back to HyperEVM. Netic eliminates this wait via the ElysiumFastBridge contract: your USDC locks in Elysium escrow (~100ms), and a bonded Solver immediately funds your personal HyperCore CREATE2 Deposit Proxy within seconds while rebalancing inventory asynchronously."
  },
  {
    q: "What happens if a solver fails to deliver USDC after I initiate a Fast-Bridge?",
    a: "Every Fast-Bridge order includes an on-chain deadline. If no solver fills before the deadline expires, anyone can permissionlessly call refundExpired(orderId) to return 100% of your escrowed USDC on Elysium—even if the contract is paused. Approved solvers also post slashable USDC bonds."
  },
  {
    q: "How does Elysium 100ms Safe-SL differ from Papertrade Hard-Bust Liquidation?",
    a: "In Papertrade Contract Set 2, the hard-bust trigger sits ~5 bps closer to entry than the zero-equity price. At 1000× leverage, crossing the bust price (~0.052%) forfeits 100% of isolated margin. Elysium 100ms Safe-SL on ConditionalOrderRegistry rejects any stop-loss inside the bust zone (StopLossInsideBustZone) and triggers a voluntary close just before bust, salvaging remaining equity (up to ~48% of margin at 1000×)."
  },
  {
    q: "What are all the fees when bridging and trading through Netic?",
    a: "1) Fast-Bridge Solver Fee: 15 bps (0.15%, hard-capped on-chain at 100 bps). 2) Papertrade Trading: 0 spread, 0 slippage, 0 funding, and 0 user gas. Profitable closes apply a 0.2 bps deadband, Asymmetric Impact scaling, a 2% protocol win fee, and a 0.5% Netic Builder Fee. Losing closes never add extra fees on top of your loss, and liquidations carry 0% builder fee."
  },
  {
    q: "What is the minimum deposit required to start trading?",
    a: "Papertrade's HyperCore sweeper requires at least 10 net USDC to arrive at your deterministic CREATE2 Deposit Proxy. First-time accounts also incur a one-time 1 USDC activation fee on Papertrade, requiring at least 11 net USDC on your initial deposit."
  },
  {
    q: "How do the Martingaler Payout Queue and $PAPER emissions work?",
    a: "Papertrade bootstraps its LP from zero using the Martingaler model. Principal USDC margin on USD-funded positions is always returned immediately on close; only profits that exceed free LP cash enter the FIFO Payout Queue and pay out automatically as subsequent losses refill the LP. Every losing close or liquidation mints $PAPER loss-rebate tokens, with an insolvency bonus scaling from 1× up to 5× over 72 hours while tracked LP is underwater."
  },
  {
    q: "Why is there a +1,000 Testnet USDC button right now?",
    a: "On Elysium Testnet (Chain ID 99801), Netic deploys a 6-decimal MockUSDC token so you can test the entire on-chain lifecycle—minting, approvals, Fast-Bridge escrow, 1000× execution, and Safe-SL triggers—without risking mainnet capital."
  }
];

export function DocsView() {
  const [section, setSection] = useState<DocsSection>("basic");
  const [openFaqIdx, setOpenFaqIdx] = useState<number | null>(0);
  const deployed = getDeployedElysiumAddresses();

  return (
    <div className="docs-layout">
      {/* Left Docs Table of Contents */}
      <aside className="panel docs-toc">
        <div className="panel-title" style={{ marginBottom: 4 }}>
          Netic Documentation
        </div>
        <div className="text-muted" style={{ fontSize: 11, marginBottom: 8 }}>
          Protocol Guide & Reference
        </div>

        <button
          className={`docs-nav-btn ${section === "basic" ? "active" : ""}`}
          onClick={() => setSection("basic")}
        >
          <span className="docs-nav-num mono">01</span>
          <div>
            <div className="docs-nav-title">Basic</div>
            <div className="docs-nav-sub">What Netic Is & How It Works</div>
          </div>
        </button>

        <button
          className={`docs-nav-btn ${section === "mechanics" ? "active" : ""}`}
          onClick={() => setSection("mechanics")}
        >
          <span className="docs-nav-num mono">02</span>
          <div>
            <div className="docs-nav-title">Mechanics</div>
            <div className="docs-nav-sub">Trader Guide & Protocol Rules</div>
          </div>
        </button>

        <button
          className={`docs-nav-btn ${section === "reference" ? "active" : ""}`}
          onClick={() => setSection("reference")}
        >
          <span className="docs-nav-num mono">03</span>
          <div>
            <div className="docs-nav-title">Reference</div>
            <div className="docs-nav-sub">FAQ & Contract Addresses</div>
          </div>
        </button>

        <div className="kv-list" style={{ marginTop: "auto" }}>
          <div className="kv-row">
            <span>Elysium Testnet</span>
            <span className="mono">{CHAINS.elysiumTestnet.id}</span>
          </div>
          <div className="kv-row">
            <span>Elysium Mainnet</span>
            <span className="mono">{CHAINS.elysiumMainnet.id}</span>
          </div>
          <div className="kv-row">
            <span>Papertrade Spec</span>
            <span className="mono text-mint">Contract Set 2</span>
          </div>
        </div>
      </aside>

      {/* Main Docs Article Content */}
      <article className="panel docs-article">
        {section === "basic" && (
          <div className="docs-section">
            <div className="docs-kicker mono">01 · BASIC</div>
            <h1 className="docs-h1">What is Netic & How It Works</h1>
            <p className="docs-lead">
              <strong>Netic</strong> is an independent <em>100ms Liquidity Rail</em> and perpetuals
              trading terminal built on <strong>Elysium L2</strong>, connecting Elysium traders
              directly to <strong>1000× synthetic perpetuals</strong> on <strong>Papertrade</strong>{" "}
              (HyperEVM & HyperCore) in a fully non-custodial flow.
            </p>

            <h2 className="docs-h2">Problems Netic Solves</h2>
            <div className="docs-card-grid">
              <div className="stat-card">
                <div className="docs-card-title">1. 1–5.5 Day Canonical Orbit Delay</div>
                <p className="docs-p">
                  Elysium delivers 100ms blocks and ~300 Mgas/s throughput, but canonical Orbit
                  withdrawals back to HyperEVM require a multi-day challenge window. Netic replaces
                  that delay with a <strong>~4-second Fast-Bridge Solver</strong>.
                </p>
              </div>
              <div className="stat-card">
                <div className="docs-card-title">2. 5 bps Hard-Bust Risk Without Native TP/SL</div>
                <p className="docs-p">
                  1000× positions on Papertrade have no native on-chain TP/SL and forfeit 100% of
                  margin upon crossing the bust trigger. Netic adds{" "}
                  <strong>Elysium 100ms Bracket TP & Safe-SL</strong> protection.
                </p>
              </div>
              <div className="stat-card">
                <div className="docs-card-title">3. Impact Curve & LP Solvency Transparency</div>
                <p className="docs-p">
                  Traders often overlook <em>Asymmetric Impact</em> haircuts, <em>Off-Hours</em>{" "}
                  holdbacks, or <em>Payout Queue</em> depth. Netic surfaces live risk telemetry and
                  exact payout simulations before every trade.
                </p>
              </div>
            </div>

            <h2 className="docs-h2">3-Layer Architecture</h2>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Layer</th>
                    <th>Network</th>
                    <th>Role in the Netic Stack</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td><strong>Execution & Automation Layer</strong></td>
                    <td className="mono">Elysium L2 (99901 / 99801)</td>
                    <td>
                      Hosts <code>ElysiumFastBridge</code>,{" "}
                      <code>ConditionalOrderRegistry</code> (100ms TP/SL), and{" "}
                      <code>BuilderFeeTracker</code> with ultra-low HYPE gas fees.
                    </td>
                  </tr>
                  <tr>
                    <td><strong>Synthetic Perp Protocol</strong></td>
                    <td className="mono">Papertrade · HyperEVM (999)</td>
                    <td>
                      Runs <code>Exchange</code> & <code>BatchExecutor</code> for 2×–1000×
                      zero-slippage, zero-funding trades priced directly via the{" "}
                      <code>0x...080e</code> BBO precompile.
                    </td>
                  </tr>
                  <tr>
                    <td><strong>Liquidity & Price Source</strong></td>
                    <td className="mono">Hyperliquid · HyperCore L1</td>
                    <td>
                      Provides live BTC/ETH orderbook BBO quotes, native USDC custody, and each
                      trader's deterministic <em>CREATE2 Deposit Proxy</em> via{" "}
                      <code>CoreWriter</code>.
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <h2 className="docs-h2">End-to-End Flow</h2>
            <div className="kv-list" style={{ gap: 10 }}>
              <div className="docs-step">
                <span className="badge badge-coral">STEP 1</span>
                <span>
                  <strong>Connect & Sign 1-Click Session Key</strong> — Authorize a scoped,
                  non-withdrawable trading key (valid 24 hours, zero gas) carrying Netic's Builder
                  Code.
                </span>
              </div>
              <div className="docs-step">
                <span className="badge badge-cyan">STEP 2</span>
                <span>
                  <strong>Fast-Bridge USDC from Elysium</strong> — Lock USDC into{" "}
                  <code>ElysiumFastBridge</code> (~100ms finality) and receive instant HyperCore
                  funding into your <em>CREATE2 Deposit Proxy</em> within ~4 seconds.
                </span>
              </div>
              <div className="docs-step">
                <span className="badge badge-mint">STEP 3</span>
                <span>
                  <strong>Trade 2×–1000× with 100ms Safe-SL</strong> — Open Long/Short BTC or ETH
                  positions at Hyperliquid BBO mid with automated Elysium Take-Profit & Safe
                  Stop-Loss guards.
                </span>
              </div>
              <div className="docs-step">
                <span className="badge badge-amber">STEP 4</span>
                <span>
                  <strong>Non-Custodial Settlement</strong> — Profits credit directly to your
                  balance (or FIFO queue if the LP is underwater), losses mint <code>$PAPER</code>,
                  and withdrawals always require your main wallet signature.
                </span>
              </div>
            </div>
          </div>
        )}

        {section === "mechanics" && (
          <div className="docs-section">
            <div className="docs-kicker mono">02 · MECHANICS</div>
            <h1 className="docs-h1">Platform Mechanics for Traders</h1>
            <p className="docs-lead">
              Everything a trader needs to know about fast-bridging, 1000× execution, Safe-SL
              protection, and net PnL calculation on <strong>Netic</strong>.
            </p>

            <h2 className="docs-h2">1. Fast-Bridge Escrow & Trustless Refund</h2>
            <p className="docs-p">
              Submitting a <strong>Fast-Bridge</strong> order escrows your USDC in{" "}
              <code>ElysiumFastBridge</code> with an on-chain <code>maxFeeBps</code> cap (hard
              protocol ceiling: 100 bps / 1%, default solver fee: <strong>15 bps</strong>) and a{" "}
              <code>deadline</code>. At least <strong>10 net USDC</strong> must reach your CREATE2
              Deposit Proxy for Papertrade's sweeper to credit your account (+1 USDC one-time
              activation fee on your first deposit). If unfilled past the deadline, 100% of your
              USDC is permissionlessly refundable via <code>refundExpired(orderId)</code>.
            </p>

            <h2 className="docs-h2">2. 1-Click Session Keys</h2>
            <p className="docs-p">
              Trading uses an ephemeral browser <em>Session Key</em> authorized once via a gasless
              EIP-712 signature from your main wallet. For tight security, Netic scopes Session Keys
              to <strong>24 hours</strong> (within Papertrade's 30-day contract cap; each individual
              trade intent expires in 1 hour, so Netic prompts re-signing when less than 1 hour
              remains). They can only open and close positions—never withdraw funds or manage{" "}
              <code>$PAPER</code> staking—and can be revoked at any time via{" "}
              <code>SessionKeyManager.revokeSessionKey</code>.
            </p>

            <h2 className="docs-h2">3. Profit Settlement: Asymmetric Impact & Payout Curves</h2>
            <p className="docs-p">
              Papertrade charges zero spread, zero slippage, and zero funding. Instead, profitable
              closes (<strong>winning closes</strong>) pass through a 4-stage pipeline:
            </p>
            <div className="kv-list">
              <div className="kv-row">
                <span>1. Jitter Deadband</span>
                <span className="mono">0.2 bps (wins &lt; 0.2 bps settle at $0)</span>
              </div>
              <div className="kv-row">
                <span>2. Holdback Band</span>
                <span className="mono">Standard: 0.75–6 bps · Off-Hours: 0.3–10 bps</span>
              </div>
              <div className="kv-row">
                <span>3. Asymmetric Impact Scale</span>
                <span className="mono">Larger price moves retain a higher % of raw gain</span>
              </div>
              <div className="kv-row">
                <span>4. Win Fee & Netic Builder Fee</span>
                <span className="mono">2.0% protocol + 0.5% Netic (97.5% net to trader)</span>
              </div>
            </div>
            <div className="callout callout-cyan">
              <strong>Losing Close Rule:</strong> Traders <strong>never</strong> pay extra fees on
              top of a losing close. Use the simulator in the <strong>Dashboard</strong> tab to
              preview exact payout retention before entering a trade.
            </div>

            <h2 className="docs-h2">4. Hard-Bust Liquidation vs Elysium 100ms Safe-SL</h2>
            <p className="docs-p">
              Every position is a discrete <strong>isolated margin</strong> slug (margin cannot be
              topped up after open; max notional <strong>$10M</strong> per position). The hard-bust
              trigger sits roughly <strong>5 bps (0.05%)</strong> closer to entry than zero-equity:
            </p>
            <div className="kv-list">
              <div className="kv-row">
                <span>100× Leverage (1.00% zero-equity)</span>
                <span className="mono">Hard-Bust ≈ 0.95% (~5% margin buffer)</span>
              </div>
              <div className="kv-row">
                <span>1000× Leverage (0.10% zero-equity)</span>
                <span className="mono text-coral">Hard-Bust ≈ 0.052% (~48% margin buffer!)</span>
              </div>
            </div>
            <p className="docs-p">
              Crossing the bust price—or submitting a manual close at/past it—forfeits{" "}
              <strong>100% of isolated margin</strong>. Enabling{" "}
              <strong>Elysium 100ms Bracket TP/SL</strong> registers your stop-loss strictly outside
              the bust zone on <code>ConditionalOrderRegistry</code>, allowing the keeper to exit
              voluntarily before bust and preserve remaining equity.
            </p>

            <h2 className="docs-h2">5. Martingaler Payout Queue & $PAPER Emissions</h2>
            <p className="docs-p">
              Principal margin on USD-funded positions is never queued and returns immediately upon
              close. If free LP cash cannot cover a winning profit immediately, the unpaid profit
              joins a <strong>FIFO Payout Queue</strong> (usable as collateral for new positions and
              automatically harvested as future losses refill the LP). Every realized loss or
              liquidation mints <code>$PAPER</code>, boosted up to <strong>5×</strong> over 72 hours
              while tracked LP is below zero.
            </p>
          </div>
        )}

        {section === "reference" && (
          <div className="docs-section">
            <div className="docs-kicker mono">03 · REFERENCE</div>
            <h1 className="docs-h1">Frequently Asked Questions (FAQ) & Contract Reference</h1>
            <p className="docs-lead">
              Answers to the most common questions on custody, fees, fast-bridging, Safe-SL
              protection, and deployed contract addresses used by <strong>Netic</strong>.
            </p>

            <h2 className="docs-h2">FAQ</h2>
            <div className="faq-list">
              {FAQ_ITEMS.map((item, idx) => {
                const isOpen = openFaqIdx === idx;
                return (
                  <div key={item.q} className={`faq-item ${isOpen ? "open" : ""}`}>
                    <button
                      className="faq-question"
                      onClick={() => setOpenFaqIdx(isOpen ? null : idx)}
                    >
                      <span>{item.q}</span>
                      <span className="mono text-amber">{isOpen ? "−" : "+"}</span>
                    </button>
                    {isOpen && <div className="faq-answer">{item.a}</div>}
                  </div>
                );
              })}
            </div>

            <h2 className="docs-h2">Netic Contracts — Elysium Testnet (Chain ID 99801)</h2>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Contract</th>
                    <th>Address</th>
                    <th>Explorer</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    { name: "ElysiumFastBridge", addr: deployed.fastBridge },
                    { name: "ConditionalOrderRegistry", addr: deployed.orderRegistry },
                    { name: "BuilderFeeTracker", addr: deployed.builderTracker },
                    { name: "MockUSDC (Testnet)", addr: deployed.usdc }
                  ].map((c) => (
                    <tr key={c.name}>
                      <td><strong>{c.name}</strong></td>
                      <td className="mono">{c.addr ?? "Not configured"}</td>
                      <td>
                        {c.addr ? (
                          <a
                            href={`${CHAINS.elysiumTestnet.explorerUrl}/address/${c.addr}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-mint mono"
                          >
                            Explorer ↗
                          </a>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <h2 className="docs-h2">Papertrade Core Contracts — HyperEVM Mainnet (Chain ID 999)</h2>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Contract</th>
                    <th>Address</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td><strong>Exchange (Proxy · Contract Set 2)</strong></td>
                    <td className="mono">{PAPERTRADE_MAINNET_CONTRACTS.exchange}</td>
                  </tr>
                  <tr>
                    <td><strong>BatchExecutor</strong></td>
                    <td className="mono">{PAPERTRADE_MAINNET_CONTRACTS.batchExecutor}</td>
                  </tr>
                  <tr>
                    <td><strong>SessionKeyManager</strong></td>
                    <td className="mono">{PAPERTRADE_MAINNET_CONTRACTS.sessionKeyManager}</td>
                  </tr>
                  <tr>
                    <td><strong>BuilderRegistry</strong></td>
                    <td className="mono">{PAPERTRADE_MAINNET_CONTRACTS.builderRegistry}</td>
                  </tr>
                  <tr>
                    <td><strong>DepositProxyFactory</strong></td>
                    <td className="mono">{PAPERTRADE_MAINNET_CONTRACTS.depositProxyFactory}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        )}
      </article>
    </div>
  );
}
