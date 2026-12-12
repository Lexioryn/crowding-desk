import type { VenueKind } from "./config";

export interface RawTicker {
  symbol: string;
  base: string;
  target: string;
  coin_id: string | null;
  rwa_id?: string | null;
  trade_url?: string | null;
  contract_type: string;
  last: number | null;
  index: number | null;
  index_basis_percentage: number | null;
  funding_rate: number | null;
  open_interest_usd: number | null;
  h24_volume: number | null;
  converted_volume?: { usd?: string | number } | null;
  converted_last?: { usd?: string | number } | null;
  last_traded: number | null;
  expired_at: number | null;
}

export interface TraceStep {
  step: string;
  detail: string;
  ms: number;
  ok: boolean;
}

export interface VenueLeg {
  venueId: string;
  venueName: string;
  kind: VenueKind;
  symbols: string[];
  tradeUrl: string | null;
  fundingPctPerHour: number; // OI-weighted across the venue's markets for this coin
  fundingApr: number;
  oiUsd: number;
  volume24hUsd: number;
  perpPriceUsd: number | null;
  indexBasisPct: number | null; // CoinGecko index_basis_percentage (perp vs venue index)
  basisVsSpotPct: number | null; // perp price vs CoinGecko spot
  lastTraded: number | null;
  stale: boolean;
  thin: boolean;
  oiShare: number; // share of this coin's OI among active legs (0 if inactive)
}

export type Direction = "longs-crowded" | "shorts-crowded" | "balanced" | "no-read";
export type Severity = "info" | "watch" | "high";

export interface Flag {
  code:
    | "funding-extreme"
    | "funding-stretched"
    | "funding-elevated"
    | "shorts-paying"
    | "venues-disagree"
    | "oi-concentrated"
    | "single-venue"
    | "basis-stretched"
    | "basis-watch"
    | "stale-venue"
    | "thin-venue";
  severity: Severity;
  text: string;
}

export interface OracleCheck {
  symbol: string;
  account: string;
  slot: number;
  priceUsd: number;
  confUsd: number;
  publishTime: number;
  ageSec: number;
  coingeckoSpotUsd: number | null;
  gapPct: number | null;
}

export interface CoinReport {
  coinId: string;
  symbol: string;
  spotUsd: number | null;
  spotChange24hPct: number | null;
  spotUpdatedAt: number | null;
  legs: VenueLeg[];
  activeVenues: number;
  totalOiUsd: number;
  volume24hUsd: number;
  weightedApr: number | null;
  maxLeg: { venue: string; apr: number } | null;
  minLeg: { venue: string; apr: number } | null;
  spreadApr: number | null;
  topVenue: { venue: string; share: number } | null;
  basisVsSpotPct: number | null;
  score: number;
  scoreParts: { funding: number; basis: number; disagreement: number; concentration: number };
  direction: Direction;
  confidence: "high" | "medium" | "low";
  flags: Flag[];
  verdict: string;
  oracle: OracleCheck | null;
}

export interface VenueStatus {
  id: string;
  name: string;
  kind: VenueKind;
  ok: boolean;
  tickers: number;
  cryptoPerps: number;
  ms: number;
  error?: string;
}

export interface ScanResult {
  generatedAt: string;
  fromCache: boolean;
  venues: VenueStatus[];
  coins: CoinReport[];
  oracles: OracleCheck[];
  trace: TraceStep[];
  method: { fundingUnit: string; thresholds: Record<string, number> };
  attribution: { text: string; url: string };
}
