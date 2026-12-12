import { NextResponse } from "next/server";
import { runScan } from "@/lib/agent";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  const force = new URL(req.url).searchParams.get("fresh") === "1";
  try {
    const scan = await runScan({ force });
    return NextResponse.json(scan, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}
