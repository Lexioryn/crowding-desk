import { CG_BASE } from "./config";

export class CoinGeckoError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

function apiKey(): string {
  const k = process.env.COINGECKO_API_KEY;
  if (!k) throw new CoinGeckoError("COINGECKO_API_KEY is not set (see .env.example)", 500);
  return k;
}

/** GET a CoinGecko Pro endpoint. The key stays on the server. One retry on 429/5xx. */
export async function cg<T>(path: string, params: Record<string, string> = {}): Promise<{ data: T; ms: number }> {
  const url = new URL(CG_BASE + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const t0 = Date.now();
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { "x-cg-pro-api-key": apiKey(), accept: "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
      });
      if (res.ok) return { data: (await res.json()) as T, ms: Date.now() - t0 };
      lastErr = new CoinGeckoError(`CoinGecko ${path} returned HTTP ${res.status}`, res.status);
      if (res.status !== 429 && res.status < 500) break;
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export interface SimplePrice { usd?: number; usd_24h_change?: number; last_updated_at?: number }

export async function spotPrices(ids: string[]): Promise<{ data: Record<string, SimplePrice>; ms: number }> {
  const out: Record<string, SimplePrice> = {};
  let ms = 0;
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const r = await cg<Record<string, SimplePrice>>("/simple/price", {
      ids: chunk.join(","), vs_currencies: "usd", include_24hr_change: "true", include_last_updated_at: "true",
    });
    Object.assign(out, r.data);
    ms += r.ms;
  }
  return { data: out, ms };
}

interface CoinListEntry { id: string; symbol: string; platforms?: Record<string, string | null> }
let mintMap: { at: number; byMint: Map<string, string> } | null = null;

/** Solana mint -> CoinGecko coin id, from /coins/list?include_platform=true (memoised 6h). */
export async function solanaMintMap(): Promise<Map<string, string>> {
  if (mintMap && Date.now() - mintMap.at < 6 * 3600_000) return mintMap.byMint;
  const { data } = await cg<CoinListEntry[]>("/coins/list", { include_platform: "true" });
  const byMint = new Map<string, string>();
  for (const c of data) {
    const m = c.platforms?.solana;
    if (m) byMint.set(m, c.id);
  }
  mintMap = { at: Date.now(), byMint };
  return byMint;
}
