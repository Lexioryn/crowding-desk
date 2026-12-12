"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { CoinReport, ScanResult, VenueLeg } from "@/lib/types";
import { EXCLUDED_VENUES, T, VENUES } from "@/lib/config";

const usd = (x: number | null | undefined) =>
  x == null ? "–" : x >= 1e9 ? "$" + (x / 1e9).toFixed(2) + "B" : x >= 1e6 ? "$" + (x / 1e6).toFixed(2) + "M" : x >= 1e3 ? "$" + (x / 1e3).toFixed(1) + "K" : "$" + x.toFixed(0);
const pct = (x: number | null | undefined, dp = 1) => (x == null ? "–" : (x > 0 ? "+" : "") + x.toFixed(dp) + "%");
const price = (x: number | null | undefined) => (x == null ? "–" : "$" + (x >= 1000 ? x.toLocaleString("en-US", { maximumFractionDigits: 2 }) : x.toPrecision(6)));
const sign = (x: number | null | undefined) => (x == null ? "" : x > 0.05 ? "pos" : x < -0.05 ? "neg" : "");
const LABEL: Record<string, string> = { "longs-crowded": "longs crowded", "shorts-crowded": "shorts crowded", balanced: "balanced", "no-read": "no read" };
const ago = (iso: string | number | null) => {
  if (iso == null) return "–";
  const t = typeof iso === "number" ? iso * 1000 : Date.parse(iso);
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 90 ? s + "s ago" : s < 5400 ? Math.round(s / 60) + "m ago" : Math.round(s / 3600) + "h ago";
};

function Attribution({ at }: { at?: string }) {
  return (
    <div className="attr">
      <span>
        Data: <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a> · derivatives tickers + spot price{at ? " · fetched " + new Date(at).toLocaleTimeString() : ""}
      </span>
      <span>Not financial advice. “Crowded” describes positioning, not a trade call.</span>
    </div>
  );
}

interface BriefResp { coin: CoinReport; freshSpot: { usd?: number; usd_24h_change?: number; last_updated_at?: number } | null; freshSpotMs: number; scanGeneratedAt: string; error?: string }
interface WalletResp { address: string; slot: number; tokenAccounts: number; recognizedByCoinGecko: number; withSolanaPerps: { coinId: string; symbol: string; amount: number; valueLabel: string | null; score: number; direction: string; confidence: string; verdict: string }[]; ms: number; error?: string }

declare global { interface Window { phantom?: { solana?: { isPhantom?: boolean; connect: (o?: { onlyIfTrusted?: boolean }) => Promise<{ publicKey: { toString(): string } }> } } } }

export default function Home() {
  const [scan, setScan] = useState<ScanResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [brief, setBrief] = useState<BriefResp | null>(null);
  const [briefLoading, setBriefLoading] = useState(false);
  const [onlyLiquid, setOnlyLiquid] = useState(true);
  const [auto, setAuto] = useState(true);
  const [addr, setAddr] = useState("");
  const [wallet, setWallet] = useState<WalletResp | null>(null);
  const [walletBusy, setWalletBusy] = useState(false);

  const load = useCallback(async (fresh = false) => {
    setLoading(true);
    try {
      const r = await fetch("/api/scan" + (fresh ? "?fresh=1" : ""), { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "scan failed");
      setScan(j);
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  // Deep links: ?coin=<coingecko id>&wallet=<solana address>
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const coin = q.get("coin");
    const w = q.get("wallet");
    if (coin) setSel(coin);
    if (w) { setAddr(w); checkWallet(w); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!auto) return;
    const id = setInterval(() => load(true), 60_000);
    return () => clearInterval(id);
  }, [auto, load]);

  const rows = useMemo(() => (scan?.coins ?? []).filter((c) => !onlyLiquid || c.totalOiUsd >= 250_000), [scan, onlyLiquid]);

  useEffect(() => {
    if (!sel && rows.length) setSel(rows[0].coinId);
  }, [rows, sel]);

  useEffect(() => {
    if (!sel) return;
    let live = true;
    setBriefLoading(true);
    fetch("/api/coin/" + encodeURIComponent(sel), { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => { if (live) setBrief(j); })
      .finally(() => live && setBriefLoading(false));
    return () => { live = false; };
  }, [sel, scan?.generatedAt]);

  const checkWallet = async (a: string) => {
    setWalletBusy(true);
    try {
      const r = await fetch("/api/wallet/" + encodeURIComponent(a.trim()), { cache: "no-store" });
      setWallet(await r.json().catch(() => ({ error: "The wallet read took too long. Try another address." } as WalletResp)));
    } finally {
      setWalletBusy(false);
    }
  };
  const connectPhantom = async () => {
    const p = window.phantom?.solana;
    if (!p?.isPhantom) { setWallet({ error: "Phantom not found in this browser. Paste an address instead." } as WalletResp); return; }
    const { publicKey } = await p.connect();
    const a = publicKey.toString();
    setAddr(a);
    checkWallet(a);
  };

  const crowded = (scan?.coins ?? []).filter((c) => c.direction === "longs-crowded" || c.direction === "shorts-crowded" ).length;
  const sol = scan?.oracles.find((o) => o.symbol === "SOL");
  const c = brief?.coin && brief.coin.coinId === sel ? brief.coin : null;

  return (
    <main className="wrap">
      <header className="mast">
        <div>
          <div className="kicker">Solana perps · funding & open interest · an agent that reads the tape</div>
          <h1>The Crowding <em>Desk</em></h1>
          <p className="deck">Every minute it pulls funding rates and open interest from Solana perps venues, compares them with spot, and tells you in plain words where a trade is getting crowded.</p>
        </div>
        <div className="mast-right">
          <div><b>{scan ? new Date(scan.generatedAt).toUTCString().replace("GMT", "UTC") : "Loading…"}</b></div>
          <div style={{ margin: "6px 0 8px" }}>{scan ? (scan.fromCache ? "cached " : "fresh ") + "scan · " + ago(scan.generatedAt) : ""}</div>
          <button className="btn solid" onClick={() => load(true)} disabled={loading}>{loading ? "Scanning…" : "Run agent now"}</button>
        </div>
      </header>

      {scan && (
        <section className="strip">
          <div><span className="lbl">Venues read</span><span className="num">{scan.venues.filter((v) => v.ok).length}/{scan.venues.length}</span></div>
          <div><span className="lbl">Coins scored</span><span className="num">{scan.coins.length}</span></div>
          <div><span className="lbl">Read as crowded</span><span className="num">{crowded}</span></div>
          {sol && (
            <div>
              <span className="lbl">Onchain check · Pyth SOL/USD on Solana</span>
              <span className="num">{price(sol.priceUsd)} @ slot {sol.slot.toLocaleString()} ({sol.ageSec}s old) vs CoinGecko {price(sol.coingeckoSpotUsd)} · gap {pct(sol.gapPct, 3)}</span>
            </div>
          )}
        </section>
      )}

      {err && <p className="err">Scan failed: {err}</p>}

      <div className="cols">
        <section>
          <h2 className="sec">Ranked by crowding</h2>
          <p className="sub">Score 0–100 from funding vs the ~{T.baselineApr}% default, basis vs CoinGecko spot, venue disagreement and OI concentration. Click a coin for its brief.</p>
          <div className="toolbar">
            <label><input type="checkbox" checked={onlyLiquid} onChange={(e) => setOnlyLiquid(e.target.checked)} /> Only coins with ≥ $250K open interest</label>
            <label><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Re-run every 60s</label>
            <span>{rows.length} shown</span>
          </div>
          <table className="ledger">
            <thead>
              <tr><th>#</th><th>Coin</th><th>Read</th><th>Score</th><th className="n">Funding APR</th><th className="n">Spread</th><th className="n">vs spot</th><th className="n">Open interest</th><th className="n">Venues</th></tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.coinId} className={(sel === r.coinId ? "sel " : "") + (r.confidence === "low" ? "low" : "")} onClick={() => setSel(r.coinId)}>
                  <td className="rank">{String(i + 1).padStart(2, "0")}</td>
                  <td className="coin">{r.symbol}</td>
                  <td><span className={"tag " + r.direction}>{LABEL[r.direction]}</span></td>
                  <td><span className="bar"><i style={{ width: r.score + "%" }} /></span><span className="num">{r.score}</span></td>
                  <td className={"n " + sign(r.weightedApr)}>{pct(r.weightedApr)}</td>
                  <td className="n">{r.spreadApr == null ? "–" : r.spreadApr.toFixed(1) + " pt"}</td>
                  <td className={"n " + sign(r.basisVsSpotPct)}>{pct(r.basisVsSpotPct, 2)}</td>
                  <td className="n">{usd(r.totalOiUsd)}</td>
                  <td className="n">{r.activeVenues}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!scan && !err && <p className="empty">The agent is reading five Solana venues…</p>}
          <Attribution at={scan?.generatedAt} />
        </section>

        <aside>
          <div className="brief">
            {!c && <p className="empty">{briefLoading ? "Writing the brief…" : brief?.error ?? "Pick a coin."}</p>}
            {c && (
              <>
                <div className="kicker">Brief · {c.confidence} confidence · score {c.score}/100</div>
                <h3>{c.symbol} <span className={"tag " + c.direction} style={{ fontSize: 13, verticalAlign: "middle" }}>{LABEL[c.direction]}</span></h3>
                <p className="verdict">{c.verdict}</p>
                <div className="facts">
                  <div><span className="lbl">OI-weighted funding</span><span className={"v " + sign(c.weightedApr)}>{pct(c.weightedApr)} APR</span></div>
                  <div><span className="lbl">Open interest</span><span className="v">{usd(c.totalOiUsd)}</span></div>
                  <div><span className="lbl">CoinGecko spot</span><span className="v">{price(brief?.freshSpot?.usd ?? c.spotUsd)}</span></div>
                </div>
                {c.flags.length > 0 && (
                  <ul className="flags">{c.flags.map((f, i) => <li key={i} className={f.severity}>{f.text}</li>)}</ul>
                )}
                <table className="legs">
                  <thead><tr><th>Venue</th><th className="n">Funding /h</th><th className="n">APR</th><th className="n">OI</th><th className="n">Share</th><th className="n">vs spot</th><th className="n">Last trade</th></tr></thead>
                  <tbody>
                    {c.legs.map((l: VenueLeg) => (
                      <tr key={l.venueId} className={l.stale || l.thin ? "off" : ""} title={l.symbols.join(", ")}>
                        <td>{l.tradeUrl ? <a href={l.tradeUrl} target="_blank" rel="noreferrer">{l.venueName}</a> : l.venueName}<span className="kind">{l.kind === "onchain" ? "onchain" : "Solana-settled"}{l.symbols.length > 1 ? " · " + l.symbols.length + " markets" : ""}</span></td>
                        <td className="n">{l.fundingPctPerHour.toFixed(4)}%</td>
                        <td className={"n " + sign(l.fundingApr)}>{pct(l.fundingApr)}</td>
                        <td className="n">{usd(l.oiUsd)}</td>
                        <td className="n">{l.oiShare ? (l.oiShare * 100).toFixed(0) + "%" : "–"}</td>
                        <td className={"n " + sign(l.basisVsSpotPct)}>{pct(l.basisVsSpotPct, 2)}</td>
                        <td className="n">{ago(l.lastTraded)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {c.oracle && (
                  <p className="note">Onchain cross-check: Pyth {c.oracle.symbol}/USD account <span className="mono">{c.oracle.account.slice(0, 6)}…</span> read from Solana at slot {c.oracle.slot.toLocaleString()} = {price(c.oracle.priceUsd)} (±{price(c.oracle.confUsd)}), {pct(c.oracle.gapPct, 3)} vs CoinGecko spot.</p>
                )}
                <p className="note">Funding is CoinGecko’s funding_rate (% per hourly interval) × 24 × 365. Struck-through venues are stale (&gt;{T.staleAfterSec / 3600}h since last trade) or under {usd(T.minLegOiUsd)} OI and do not count.</p>
                <Attribution at={brief?.scanGeneratedAt} />
              </>
            )}
          </div>
        </aside>
      </div>

      <section className="lower">
        <div>
          <h2 className="sec">Check a Solana wallet</h2>
          <p className="sub">Read-only. Balances come straight from Solana RPC, mints are matched to coins with CoinGecko, then the agent shows crowding for what you hold. Nothing is signed.</p>
          <div className="wallet-form">
            <input value={addr} onChange={(e) => setAddr(e.target.value)} placeholder="Solana address" spellCheck={false} />
            <button className="btn" onClick={() => checkWallet(addr)} disabled={walletBusy || !addr}>{walletBusy ? "Reading…" : "Check"}</button>
            <button className="btn" onClick={connectPhantom}>Connect Phantom</button>
          </div>
          {wallet?.error && <p className="err">{wallet.error}</p>}
          {wallet && !wallet.error && (
            <div className="venues">
              <p className="sub">Slot {wallet.slot.toLocaleString()} · {wallet.tokenAccounts} token balances · {wallet.recognizedByCoinGecko} recognized by CoinGecko · {wallet.withSolanaPerps.length} have Solana perps</p>
              {wallet.withSolanaPerps.length === 0 && <p className="sub">None of this wallet’s assets trade on the Solana perps venues we read.</p>}
              {wallet.withSolanaPerps.map((h) => (
                <div key={h.coinId}>
                  <b>{h.symbol}</b> <span className="num">{h.amount.toLocaleString("en-US", { maximumFractionDigits: 4 })}{h.valueLabel ? " ≈ " + h.valueLabel : ""}</span> <span className={"tag " + h.direction}>{LABEL[h.direction]}</span> <span className="num">score {h.score}</span>
                  <div style={{ border: 0, padding: "4px 0 0", color: "var(--ink-2)" }}>{h.verdict}</div>
                </div>
              ))}
              <Attribution />
            </div>
          )}
        </div>
        <div>
          <h2 className="sec">Agent trace</h2>
          <p className="sub">What the agent did on its last run, step by step.</p>
          <div className="trace">
            {(scan?.trace ?? []).map((t, i) => (
              <div key={i} className={t.ok ? "" : "bad"}><span>{t.step}<small>{t.detail}</small></span><span style={{ textAlign: "right" }}>{t.ms} ms</span></div>
            ))}
          </div>
          <h2 className="sec" style={{ marginTop: 26 }}>Venues & why they count as Solana</h2>
          <div className="venues">
            {VENUES.map((v) => {
              const st = scan?.venues.find((s) => s.id === v.id);
              return (
                <div key={v.id}>
                  <b>{v.name}</b> · {v.kind === "onchain" ? "fully onchain" : "Solana-settled, offchain matching"} · funding {v.fundingInterval}{st ? " · " + (st.ok ? st.cryptoPerps + " crypto perps" : "unavailable") : ""}
                  <div style={{ border: 0, padding: "2px 0 0", color: "var(--ink-2)" }}>{v.evidence} <a href={v.evidenceUrl} target="_blank" rel="noreferrer">source</a></div>
                </div>
              );
            })}
            {EXCLUDED_VENUES.map((e) => <div key={e.id} style={{ color: "var(--ink-2)" }}><b>Left out: {e.id}</b> · {e.reason}</div>)}
          </div>
        </div>
      </section>

      <footer>
        <span>The Crowding Desk · built for the CoinGecko API × Superteam “Long Tail” hackathon</span>
        <span>Data: <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a> · Onchain reads: Solana mainnet (Pyth price accounts, wallet balances)</span>
      </footer>
    </main>
  );
}
