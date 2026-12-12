#!/usr/bin/env node
// Runs one agent pass against a running app (npm run start / npm run dev) and prints the ranked read.
// Usage: npm run agent            (defaults to http://localhost:3000)
//        APP_URL=https://your-site.netlify.app npm run agent
const base = process.env.APP_URL || "http://localhost:3000";
const res = await fetch(base + "/api/scan?fresh=1");
if (!res.ok) { console.error("scan failed", res.status, await res.text()); process.exit(1); }
const scan = await res.json();
console.log("The Crowding Desk · scan " + scan.generatedAt + " · " + scan.attribution.text);
for (const t of scan.trace) console.log("  [" + String(t.ms).padStart(5) + " ms] " + (t.ok ? "ok " : "ERR") + " " + t.step + " - " + t.detail);
const reliable = scan.coins.filter((c) => c.confidence !== "low").slice(0, Number(process.env.TOP || 10));
console.log("\nTop reads (medium/high confidence):");
for (const c of reliable) console.log("\n" + String(c.score).padStart(3) + "  " + c.verdict + "\n" + c.flags.map((f) => "       - " + f.text).join("\n"));
console.log("\nNot financial advice. Crowded describes positioning, not a trade call.");
