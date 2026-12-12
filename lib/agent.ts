import { ATTRIBUTION, EXCLUDED_VENUES, HOURS_PER_YEAR, PYTH_FEEDS, T, VENUES, type VenueMeta } from "./config";
import { cg, spotPrices, type SimplePrice } from "./coingecko";
import { readPythPrices } from "./solana";
import type { CoinReport, Direction, Flag, OracleCheck, RawTicker, ScanResult, TraceStep, VenueLeg, VenueStatus } from "./types";

const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? parseFloat(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
};
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
export const fmtPct = (x: number, dp = 1) => (x > 0 ? "+" : "") + x.toFixed(dp) + "%";
export const fmtUsd = (x: number) =>
  x >= 1e9 ? "$" + (x / 1e9).toFixed(2) + "B" : x >= 1e6 ? "$" + (x / 1e6).toFixed(2) + "M" : x >= 1e3 ? "$" + (x / 1e3).toFixed(1) + "K" : "$" + x.toFixed(0);
const fmtApr = (x: number) => fmtPct(x, 1) + " annualized";
const fmtAbsApr = (x: number) => Math.abs(x).toFixed(1) + "% annualized";

/** Group one venue's tickers by CoinGecko coin id into a single leg per coin. */
export function buildLegs(venue: VenueMeta, tickers: RawTicker[], nowSec: number): Map<string, VenueLeg> {
  const groups = new Map<string, RawTicker[]>();
  for (const t of tickers) {
    if (!t.coin_id || t.contract_type !== "perpetual" || num(t.funding_rate) === null) continue;
    if (t.expired_at) continue;
    const g = groups.get(t.coin_id) ?? [];
    g.push(t);
    groups.set(t.coin_id, g);
  }
  const legs = new Map<string, VenueLeg>();
  for (const [coinId, g] of groups) {
    const oi = g.reduce((s, t) => s + (num(t.open_interest_usd) ?? 0), 0);
    const fr = oi > 0
      ? g.reduce((s, t) => s + (num(t.funding_rate) ?? 0) * (num(t.open_interest_usd) ?? 0), 0) / oi
      : g.reduce((s, t) => s + (num(t.funding_rate) ?? 0), 0) / g.length;
    const top = [...g].sort((a, b) => (num(b.open_interest_usd) ?? 0) - (num(a.open_interest_usd) ?? 0))[0];
    const lastTraded = Math.max(...g.map((t) => t.last_traded ?? 0)) || null;
    legs.set(coinId, {
      venueId: venue.id,
      venueName: venue.name,
      kind: venue.kind,
      symbols: g.map((t) => t.symbol),
      tradeUrl: top.trade_url ?? null,
      fundingPctPerHour: fr,
      fundingApr: fr * HOURS_PER_YEAR,
      oiUsd: oi,
      volume24hUsd: g.reduce((s, t) => s + (num(t.converted_volume?.usd) ?? 0), 0),
      perpPriceUsd: num(top.converted_last?.usd) ?? null,
      indexBasisPct: num(top.index_basis_percentage),
      basisVsSpotPct: null,
      lastTraded,
      stale: !lastTraded || nowSec - lastTraded > T.staleAfterSec,
      thin: oi < T.minLegOiUsd,
      oiShare: 0,
    });
  }
  return legs;
}

/** Deterministic, rule-based read of one coin. Every sentence quotes the numbers it rests on. */
export function analyzeCoin(coinId: string, symbol: string, legs: VenueLeg[], spot: SimplePrice | undefined, oracle: OracleCheck | null): CoinReport {
  const spotUsd = spot?.usd ?? null;
  const unitNotes: string[] = [];
  for (const l of legs) {
    l.basisVsSpotPct = null;
    if (!spotUsd || !l.perpPriceUsd) continue;
    // Some venues list 1000x contracts (e.g. kBONK) under the base coin id. Normalise exact multiples, otherwise skip basis.
    let p = l.perpPriceUsd;
    for (const m of [1000, 1_000_000]) if (Math.abs(p / spotUsd / m - 1) < 0.05) { p = p / m; unitNotes.push(l.venueName + " quotes a " + m.toLocaleString("en-US") + "x contract (" + l.symbols[0] + "); price divided by " + m.toLocaleString("en-US") + " before comparing with spot."); }
    const dev = ((p - spotUsd) / spotUsd) * 100;
    if (Math.abs(dev) > 20) { unitNotes.push(l.venueName + " price ($" + l.perpPriceUsd.toPrecision(6) + ") does not match CoinGecko spot units, so its basis is skipped."); continue; }
    l.basisVsSpotPct = dev;
  }
  const active = legs.filter((l) => !l.stale && !l.thin);
  const totalOi = active.reduce((s, l) => s + l.oiUsd, 0);
  for (const l of legs) l.oiShare = !l.stale && !l.thin && totalOi > 0 ? l.oiUsd / totalOi : 0;
  legs.sort((a, b) => b.oiUsd - a.oiUsd);

  const flags: Flag[] = unitNotes.map((text) => ({ code: "thin-venue" as const, severity: "info" as const, text }));
  for (const l of legs) {
    if (l.stale) flags.push({ code: "stale-venue", severity: "info", text: l.venueName + " is left out: CoinGecko shows its last trade " + (l.lastTraded ? Math.round((Date.now() / 1000 - l.lastTraded) / 3600) + "h ago" : "unknown") + "." });
    else if (l.thin) flags.push({ code: "thin-venue", severity: "info", text: l.venueName + " is left out: only " + fmtUsd(l.oiUsd) + " open interest (minimum " + fmtUsd(T.minLegOiUsd) + ")." });
  }

  const base = {
    coinId, symbol, spotUsd, spotChange24hPct: spot?.usd_24h_change ?? null, spotUpdatedAt: spot?.last_updated_at ?? null,
    legs, activeVenues: active.length, totalOiUsd: totalOi, volume24hUsd: active.reduce((s, l) => s + l.volume24hUsd, 0), oracle,
  };

  if (!active.length) {
    return {
      ...base, weightedApr: null, maxLeg: null, minLeg: null, spreadApr: null, topVenue: null, basisVsSpotPct: null,
      score: 0, scoreParts: { funding: 0, basis: 0, disagreement: 0, concentration: 0 }, direction: "no-read", confidence: "low", flags,
      verdict: symbol + ": no read. None of the Solana venues has a fresh market with at least " + fmtUsd(T.minLegOiUsd) + " open interest for it right now.",
    };
  }

  const wApr = active.reduce((s, l) => s + l.fundingApr * l.oiUsd, 0) / totalOi;
  const basisLegs = active.filter((l) => l.basisVsSpotPct !== null);
  const basisOi = basisLegs.reduce((s, l) => s + l.oiUsd, 0);
  const wBasis = basisOi > 0 ? basisLegs.reduce((s, l) => s + (l.basisVsSpotPct as number) * l.oiUsd, 0) / basisOi : null;
  const byApr = [...active].sort((a, b) => b.fundingApr - a.fundingApr);
  const maxL = byApr[0], minL = byApr[byApr.length - 1];
  const spread = active.length > 1 ? maxL.fundingApr - minL.fundingApr : null;
  const top = active[0];
  const nearBase = (l: VenueLeg) => Math.abs(l.fundingApr) <= T.baselineApr + 2;

  // --- funding level
  if (wApr >= T.extremeApr) flags.push({ code: "funding-extreme", severity: "high", text: "Longs are paying " + fmtApr(wApr) + " (OI-weighted across " + active.length + " venue" + (active.length > 1 ? "s" : "") + "). That is far above the ~" + T.baselineApr + "% default these venues charge." });
  else if (wApr >= T.stretchedApr) flags.push({ code: "funding-stretched", severity: "high", text: "Longs are paying " + fmtApr(wApr) + " OI-weighted, well above the ~" + T.baselineApr + "% default." });
  else if (wApr >= T.elevatedApr) flags.push({ code: "funding-elevated", severity: "watch", text: "Funding is elevated at " + fmtApr(wApr) + " OI-weighted (default is ~" + T.baselineApr + "%)." });
  else if (wApr <= T.shortsPayingApr) flags.push({ code: "shorts-paying", severity: wApr <= -T.stretchedApr ? "high" : "watch", text: "Shorts are paying longs " + fmtAbsApr(wApr) + " OI-weighted, so the short side is the crowded one." });

  // --- venues disagree
  if (spread !== null && maxL.fundingApr >= T.disagreeMinAbsApr && minL.fundingApr <= -T.disagreeMinAbsApr && spread >= T.disagreeSpreadApr) {
    flags.push({ code: "venues-disagree", severity: "watch", text: "Venues disagree: longs pay " + fmtApr(maxL.fundingApr) + " on " + maxL.venueName + " while shorts pay " + fmtAbsApr(minL.fundingApr) + " on " + minL.venueName + " (" + spread.toFixed(1) + " pt gap)." });
  } else if (spread !== null && spread >= T.stretchedApr) {
    flags.push({ code: "venues-disagree", severity: "watch", text: "Funding is uneven: " + maxL.venueName + " at " + fmtApr(maxL.fundingApr) + " vs " + minL.venueName + " at " + fmtApr(minL.fundingApr) + " (" + spread.toFixed(1) + " pt gap)." });
  }

  // --- concentration
  if (active.length === 1) flags.push({ code: "single-venue", severity: "info", text: "Only " + top.venueName + " has a live, liquid market (" + fmtUsd(top.oiUsd) + " OI), so this read rests on one venue." });
  else if (top.oiShare >= T.concentrationShare) flags.push({ code: "oi-concentrated", severity: "watch", text: (top.oiShare * 100).toFixed(0) + "% of open interest sits on " + top.venueName + " (" + fmtUsd(top.oiUsd) + " of " + fmtUsd(totalOi) + "), so positioning is concentrated there." });

  // --- basis vs CoinGecko spot
  if (wBasis !== null && Math.abs(wBasis) >= T.basisStretchedPct) flags.push({ code: "basis-stretched", severity: "high", text: "Perps trade " + fmtPct(wBasis, 2) + " vs CoinGecko spot ($" + (spotUsd as number).toPrecision(6) + "), OI-weighted. That gap is stretched." });
  else if (wBasis !== null && Math.abs(wBasis) >= T.basisWatchPct) flags.push({ code: "basis-watch", severity: "watch", text: "Perps trade " + fmtPct(wBasis, 2) + " vs CoinGecko spot ($" + (spotUsd as number).toPrecision(6) + "), OI-weighted." });

  // --- score (0-100)
  const excess = wApr > 0 ? Math.max(0, wApr - T.baselineApr) : Math.abs(wApr);
  const parts = {
    funding: 45 * clamp01(excess / 90),
    basis: wBasis === null ? 0 : 25 * clamp01(Math.abs(wBasis) / 1.0),
    disagreement: spread === null ? 0 : 15 * clamp01(spread / 100),
    concentration: active.length > 1 && top.oiShare >= T.concentrationShare ? 15 * clamp01((top.oiShare - T.concentrationShare) / (1 - T.concentrationShare)) : 0,
  };
  const score = Math.round(parts.funding + parts.basis + parts.disagreement + parts.concentration);

  let direction: Direction = "balanced";
  if (wApr >= T.elevatedApr) direction = "longs-crowded";
  else if (wApr <= T.shortsPayingApr) direction = "shorts-crowded";
  else if (wBasis !== null && wBasis >= T.basisStretchedPct) direction = "longs-crowded";
  else if (wBasis !== null && wBasis <= -T.basisStretchedPct) direction = "shorts-crowded";

  const confidence = totalOi >= T.highConfidenceOiUsd && active.length >= 2 ? "high" : totalOi >= T.mediumConfidenceOiUsd ? "medium" : "low";

  // --- plain-English verdict
  const s: string[] = [];
  const headline = direction === "longs-crowded" ? "longs look crowded" : direction === "shorts-crowded" ? "shorts look crowded" : "balanced";
  if (spread !== null && maxL.fundingApr >= T.elevatedApr && nearBase(minL)) {
    s.push("Longs are paying " + fmtApr(maxL.fundingApr) + " on " + maxL.venueName + " while " + minL.venueName + " is near flat at " + fmtPct(minL.fundingApr) + ".");
  } else if (spread !== null && minL.fundingApr <= T.shortsPayingApr && nearBase(maxL)) {
    s.push("Shorts are paying " + fmtAbsApr(minL.fundingApr) + " on " + minL.venueName + " while " + maxL.venueName + " sits at " + fmtPct(maxL.fundingApr) + ".");
  }
  s.push("OI-weighted funding across " + active.length + " fresh Solana venue" + (active.length > 1 ? "s" : "") + " is " + fmtApr(wApr) + " on " + fmtUsd(totalOi) + " open interest" + (Math.abs(wApr) <= T.baselineApr + 2 ? ", close to the ~" + T.baselineApr + "% default rate" : "") + ".");
  if (wBasis !== null && spotUsd) s.push("Perp prices sit " + (Math.abs(wBasis) < 0.005 ? "within 0.01% of" : fmtPct(wBasis, 2) + " from") + " CoinGecko spot ($" + spotUsd.toPrecision(6) + ").");
  if (top.oiShare >= T.concentrationShare && active.length > 1) s.push((top.oiShare * 100).toFixed(0) + "% of that OI is on " + top.venueName + ".");
  if (direction === "balanced" && flags.every((f) => f.severity === "info")) s.push("Nothing here looks crowded right now.");
  else if (direction === "balanced") s.push("Overall positioning is not one-sided, but see the flags below.");
  const verdict = symbol + ": " + headline + ". " + s.join(" ");

  return {
    ...base, weightedApr: wApr,
    maxLeg: { venue: maxL.venueName, apr: maxL.fundingApr }, minLeg: { venue: minL.venueName, apr: minL.fundingApr },
    spreadApr: spread, topVenue: { venue: top.venueName, share: top.oiShare }, basisVsSpotPct: wBasis,
    score, scoreParts: parts, direction, confidence, flags, verdict,
  };
}

interface ExchangeResp { name: string; tickers?: RawTicker[] }

let memo: { at: number; result: ScanResult } | null = null;
const MEMO_MS = 30_000;

/** The agent loop: fetch every venue, fetch spot, read Solana, analyze, rank. */
export async function runScan(opts: { force?: boolean } = {}): Promise<ScanResult> {
  if (!opts.force && memo && Date.now() - memo.at < MEMO_MS) return { ...memo.result, fromCache: true };
  const trace: TraceStep[] = [];
  const tScan = Date.now();
  const nowSec = Math.floor(Date.now() / 1000);

  // 1. venues in parallel
  const venueStatus: VenueStatus[] = [];
  const legsByCoin = new Map<string, VenueLeg[]>();
  const symbolByCoin = new Map<string, string>();
  await Promise.all(VENUES.map(async (v) => {
    try {
      const { data, ms } = await cg<ExchangeResp>("/derivatives/exchanges/" + v.id, { include_tickers: "unexpired" });
      const tickers = data.tickers ?? [];
      const legs = buildLegs(v, tickers, nowSec);
      for (const [coinId, leg] of legs) {
        const arr = legsByCoin.get(coinId) ?? [];
        arr.push(leg);
        legsByCoin.set(coinId, arr);
        for (const t of tickers.filter((x) => x.coin_id === coinId)) {
          const cur = symbolByCoin.get(coinId);
          if (!cur || t.base.length < cur.length) symbolByCoin.set(coinId, t.base.toUpperCase());
        }
      }
      venueStatus.push({ id: v.id, name: v.name, kind: v.kind, ok: true, tickers: tickers.length, cryptoPerps: legs.size, ms });
      trace.push({ step: "Fetch " + v.name, detail: "GET /derivatives/exchanges/" + v.id + " -> " + tickers.length + " tickers, " + legs.size + " crypto perps", ms, ok: true });
    } catch (e) {
      venueStatus.push({ id: v.id, name: v.name, kind: v.kind, ok: false, tickers: 0, cryptoPerps: 0, ms: 0, error: (e as Error).message });
      trace.push({ step: "Fetch " + v.name, detail: "failed: " + (e as Error).message + " (scan continues without it)", ms: 0, ok: false });
    }
  }));
  venueStatus.sort((a, b) => VENUES.findIndex((v) => v.id === a.id) - VENUES.findIndex((v) => v.id === b.id));

  // 2. spot prices
  const ids = [...legsByCoin.keys()];
  let spot: Record<string, SimplePrice> = {};
  try {
    const r = await spotPrices(ids);
    spot = r.data;
    trace.push({ step: "Fetch CoinGecko spot", detail: "GET /simple/price for " + ids.length + " coins -> " + Object.keys(spot).length + " prices", ms: r.ms, ok: true });
  } catch (e) {
    trace.push({ step: "Fetch CoinGecko spot", detail: "failed: " + (e as Error).message + " (basis vs spot skipped)", ms: 0, ok: false });
  }

  // 3. Solana onchain oracle read
  const oracles: OracleCheck[] = [];
  const t3 = Date.now();
  try {
    const { slot, prices } = await readPythPrices(Object.keys(PYTH_FEEDS));
    for (const p of prices) {
      const cgUsd = spot[PYTH_FEEDS[Object.keys(PYTH_FEEDS).find((k) => PYTH_FEEDS[k].symbol === p.symbol) as string].coinId]?.usd ?? null;
      oracles.push({ ...p, coingeckoSpotUsd: cgUsd, gapPct: cgUsd ? ((cgUsd - p.priceUsd) / p.priceUsd) * 100 : null });
    }
    trace.push({ step: "Read Solana (Pyth)", detail: "getMultipleAccounts at slot " + slot + " -> decoded " + prices.length + " Pyth price accounts", ms: Date.now() - t3, ok: true });
  } catch (e) {
    trace.push({ step: "Read Solana (Pyth)", detail: "failed: " + (e as Error).message, ms: Date.now() - t3, ok: false });
  }

  // 4. analyze
  const t4 = Date.now();
  const coins = ids.map((id) => analyzeCoin(id, symbolByCoin.get(id) ?? id.toUpperCase(), legsByCoin.get(id) ?? [], spot[id], oracles.find((o) => PYTH_FEEDS[id]?.symbol === o.symbol) ?? null));
  // Rank: coins with a reliable read (medium/high confidence) first, then by score.
  const tier = (c: CoinReport) => (c.confidence === "low" ? 1 : 0);
  coins.sort((a, b) => tier(a) - tier(b) || b.score - a.score || b.totalOiUsd - a.totalOiUsd);
  const flagged = coins.filter((c) => c.direction === "longs-crowded" || c.direction === "shorts-crowded").length;
  trace.push({ step: "Analyze", detail: coins.length + " coins scored; " + flagged + " read as crowded; " + coins.filter((c) => c.direction === "no-read").length + " with no fresh liquid market", ms: Date.now() - t4, ok: true });
  trace.push({ step: "Total", detail: "scan finished", ms: Date.now() - tScan, ok: venueStatus.some((v) => v.ok) });

  const result: ScanResult = {
    generatedAt: new Date().toISOString(),
    fromCache: false,
    venues: venueStatus,
    coins,
    oracles,
    trace,
    method: {
      fundingUnit: "CoinGecko funding_rate = % per hourly funding interval; APR = rate x 24 x 365. Excluded venues: " + EXCLUDED_VENUES.map((e) => e.id).join(", "),
      thresholds: { ...T },
    },
    attribution: ATTRIBUTION,
  };
  memo = { at: Date.now(), result };
  return result;
}
