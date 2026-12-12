import { DEFAULT_SOLANA_RPC, PYTH_FEEDS, PYTH_RECEIVER_PROGRAM } from "./config";
import type { OracleCheck } from "./types";

export const rpcUrl = () => process.env.SOLANA_RPC_URL || DEFAULT_SOLANA_RPC;
export const NATIVE_SOL_MINT = "So11111111111111111111111111111111111111112";
const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];

async function rpc<T>(method: string, params: unknown[], timeoutMs = 12000, maxBytes = 0): Promise<T> {
  const res = await fetch(rpcUrl(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Solana RPC ${method} HTTP ${res.status}`);
  let text: string;
  if (maxBytes && res.body) {
    // Stop reading early so a huge wallet cannot exhaust the function's memory or time.
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) { await reader.cancel(); throw new Error("response too large"); }
      chunks.push(value);
    }
    text = Buffer.concat(chunks).toString("utf8");
  } else text = await res.text();
  const j = JSON.parse(text) as { result?: T; error?: { message: string } };
  if (j.error) throw new Error(`Solana RPC ${method}: ${j.error.message}`);
  return j.result as T;
}

interface AccountInfo { data: [string, string]; owner: string }

/**
 * Reads Pyth PriceUpdateV2 accounts directly from Solana and decodes price, confidence,
 * exponent and publish time. Feed id and owner program are checked before use.
 */
export async function readPythPrices(coinIds: string[]): Promise<{ slot: number; prices: Omit<OracleCheck, "coingeckoSpotUsd" | "gapPct">[] }> {
  const feeds = coinIds.map((id) => PYTH_FEEDS[id]).filter(Boolean);
  if (!feeds.length) return { slot: 0, prices: [] };
  const r = await rpc<{ context: { slot: number }; value: (AccountInfo | null)[] }>("getMultipleAccounts", [
    feeds.map((f) => f.account),
    { encoding: "base64", commitment: "confirmed" },
  ]);
  const now = Math.floor(Date.now() / 1000);
  const prices: Omit<OracleCheck, "coingeckoSpotUsd" | "gapPct">[] = [];
  r.value.forEach((acc, i) => {
    const f = feeds[i];
    if (!acc || acc.owner !== PYTH_RECEIVER_PROGRAM) return;
    const b = Buffer.from(acc.data[0], "base64");
    let o = 8 + 32; // discriminator + write authority
    o += b[o] === 0 ? 2 : 1; // VerificationLevel: Partial{u8} | Full
    const feedId = b.subarray(o, o + 32).toString("hex");
    if (feedId !== f.feedId) return;
    o += 32;
    const price = b.readBigInt64LE(o);
    const conf = b.readBigUInt64LE(o + 8);
    const expo = b.readInt32LE(o + 16);
    const publishTime = Number(b.readBigInt64LE(o + 20));
    const scale = Math.pow(10, expo);
    prices.push({
      symbol: f.symbol, account: f.account, slot: r.context.slot,
      priceUsd: Number(price) * scale, confUsd: Number(conf) * scale,
      publishTime, ageSec: now - publishTime,
    });
  });
  return { slot: r.context.slot, prices };
}

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isSolanaAddress = (s: string) => BASE58.test(s);

export class WalletReadError extends Error {}
const WALLET_RPC_MS = 8000;
const WALLET_MAX_BYTES = 6_000_000;
const TOO_LARGE = "This wallet is too large to read on the free Solana RPC. Try another address.";

export interface WalletHolding { mint: string; uiAmount: number }

/** Read-only: native SOL balance plus SPL / Token-2022 balances for a wallet. */
export async function walletHoldings(owner: string): Promise<{ slot: number; sol: number; tokens: WalletHolding[] }> {
  let res;
  try {
    res = await walletRpcCalls(owner);
  } catch (e) {
    const m = (e as Error).message || "";
    if (/timed? ?out|abort|429|too many|HTTP 5\d\d|exceeded|limit|large|scan aborted/i.test(m)) throw new WalletReadError(TOO_LARGE);
    throw new WalletReadError("Could not read this wallet from Solana right now. Try again in a moment.");
  }
  const [bal, ...tokenRes] = res;
  const agg = new Map<string, number>();
  for (const tr of tokenRes)
    for (const a of tr.value) {
      const info = a.account.data.parsed.info;
      const amt = info.tokenAmount.uiAmount ?? 0;
      if (amt > 0) agg.set(info.mint, (agg.get(info.mint) ?? 0) + amt);
    }
  return { slot: bal.context.slot, sol: bal.value / 1e9, tokens: [...agg].map(([mint, uiAmount]) => ({ mint, uiAmount })) };
}

function walletRpcCalls(owner: string) {
  return Promise.all([
    rpc<{ context: { slot: number }; value: number }>("getBalance", [owner, { commitment: "confirmed" }], WALLET_RPC_MS, WALLET_MAX_BYTES),
    ...TOKEN_PROGRAMS.map((programId) =>
      rpc<{ value: { account: { data: { parsed: { info: { mint: string; tokenAmount: { uiAmount: number | null } } } } } }[] }>(
        "getTokenAccountsByOwner",
        [owner, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }],
        WALLET_RPC_MS,
        WALLET_MAX_BYTES,
      ),
    ),
  ]);
}
