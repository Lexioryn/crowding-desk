import { NextResponse } from "next/server";
import { runScan, fmtUsd } from "@/lib/agent";
import { solanaMintMap } from "@/lib/coingecko";
import { isSolanaAddress, NATIVE_SOL_MINT, walletHoldings, WalletReadError } from "@/lib/solana";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ address: string }> }) {
  const { address } = await ctx.params;
  const headers = { "Cache-Control": "no-store" };
  if (!isSolanaAddress(address)) return NextResponse.json({ error: "That is not a valid Solana address." }, { status: 400, headers });
  try {
    const t0 = Date.now();
    const [scan, wallet, mintMap] = await Promise.all([runScan(), walletHoldings(address), solanaMintMap()]);
    const holdings: { coinId: string; mint: string; amount: number }[] = [];
    if (wallet.sol > 0) holdings.push({ coinId: "solana", mint: NATIVE_SOL_MINT, amount: wallet.sol });
    for (const t of wallet.tokens) {
      const coinId = t.mint === NATIVE_SOL_MINT ? "solana" : mintMap.get(t.mint);
      if (!coinId) continue;
      const ex = holdings.find((h) => h.coinId === coinId);
      if (ex) ex.amount += t.uiAmount; else holdings.push({ coinId, mint: t.mint, amount: t.uiAmount });
    }
    const matched = holdings
      .map((h) => {
        const coin = scan.coins.find((c) => c.coinId === h.coinId);
        if (!coin) return null;
        const valueUsd = coin.spotUsd ? coin.spotUsd * h.amount : null;
        return { ...h, valueUsd, valueLabel: valueUsd !== null ? fmtUsd(valueUsd) : null, symbol: coin.symbol, score: coin.score, direction: coin.direction, confidence: coin.confidence, verdict: coin.verdict };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => b.score - a.score);
    return NextResponse.json(
      {
        address,
        slot: wallet.slot,
        tokenAccounts: wallet.tokens.length,
        recognizedByCoinGecko: holdings.length,
        withSolanaPerps: matched,
        ms: Date.now() - t0,
        attribution: scan.attribution,
      },
      { headers },
    );
  } catch (e) {
    if (e instanceof WalletReadError) return NextResponse.json({ error: e.message }, { status: 422, headers });
    return NextResponse.json({ error: "Could not build the crowding read right now. Try again in a moment." }, { status: 502, headers });
  }
}
