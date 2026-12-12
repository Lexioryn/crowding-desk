import { NextResponse } from "next/server";
import { runScan } from "@/lib/agent";
import { spotPrices } from "@/lib/coingecko";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const headers = { "Cache-Control": "no-store" };
  try {
    const scan = await runScan();
    const coin = scan.coins.find((c) => c.coinId === id);
    if (!coin) return NextResponse.json({ error: "No Solana perps market found for " + id }, { status: 404, headers });
    // fresh spot read for this coin, so the brief shows the latest CoinGecko price
    const t0 = Date.now();
    const { data } = await spotPrices([id]);
    return NextResponse.json(
      {
        coin,
        freshSpot: data[id] ?? null,
        freshSpotMs: Date.now() - t0,
        scanGeneratedAt: scan.generatedAt,
        venues: scan.venues,
        trace: scan.trace,
        attribution: scan.attribution,
      },
      { headers },
    );
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502, headers });
  }
}
