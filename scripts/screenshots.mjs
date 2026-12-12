#!/usr/bin/env node
// Takes README screenshots with headless Chrome/Chromium against a running app.
// Usage: APP_URL=http://localhost:3000 CHROME=/usr/bin/google-chrome WALLET=<address> npm run screenshots
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
const base = process.env.APP_URL || "http://localhost:3000";
const chrome = process.env.CHROME || "google-chrome";
mkdirSync("docs/screenshots", { recursive: true });
const shots = [
  ["01-overview.png", "/", "1440,1500"],
  ["02-brief.png", "/?coin=" + (process.env.COIN || "solana"), "1440,1100"],
  ["03-wallet-trace.png", "/?wallet=" + (process.env.WALLET || ""), "1440,2600"],
];
for (const [file, path, size] of shots) {
  execFileSync(chrome, ["--headless=new", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", "--window-size=" + size, "--virtual-time-budget=20000", "--screenshot=docs/screenshots/" + file, base + path], { stdio: "inherit" });
  console.log("saved docs/screenshots/" + file);
}
