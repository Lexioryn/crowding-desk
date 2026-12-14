# The Crowding Desk — Solana perps funding agent

An agent that pulls **funding rates and open interest from Solana perps venues** via the CoinGecko API, compares them with CoinGecko spot and an onchain Pyth oracle read, and tells you in plain English when a trade is getting **crowded** or **stretched**.

> Live app: https://crowding-desk.netlify.app
> Repo: https://github.com/Lexioryn/crowding-desk
> Demo video: https://x.com/Lexioryn/status/2132391940796592604
> Built for the CoinGecko API × Superteam "Long Tail" hackathon — AI Agents track. Built from scratch during the hackathon (December 2026).
> Not financial advice. "Crowded" describes positioning, never a trade call.

![Overview](docs/screenshots/01-overview.png)

## What it does

Every run (on page load, every 60 s, or `npm run agent`), the agent:

1. Fetches every ticker from 5 Solana perps venues (CoinGecko `/derivatives/exchanges/{id}`).
2. Groups markets per coin (OI-weighted when a venue has several pools, e.g. GMX), drops stale markets (last trade > 3 h) and thin ones (< $10K OI).
3. Fetches CoinGecko spot (`/simple/price`) for every coin and computes perp-vs-spot basis.
4. Reads Pyth SOL/BTC/ETH price accounts straight from Solana as an onchain cross-check.
5. Applies deterministic rules and writes a verdict per coin, with every sentence quoting the numbers behind it:
   - **Funding level**: OI-weighted funding annualized vs the ~10.95% default (0.01% per 8 h) these venues charge. Elevated ≥ 30%, stretched ≥ 60%, extreme ≥ 100%; shorts crowded ≤ −10%.
   - **Venues disagree**: longs pay on one venue while shorts pay on another (≥ 20 pt gap).
   - **OI concentrated**: one venue holds ≥ 75% of the coin's open interest, or only one venue is live.
   - **Basis stretched**: perps ≥ 0.3% (watch) / ≥ 0.75% (stretched) away from CoinGecko spot.
6. Scores each coin 0–100 (funding 45, basis 25, disagreement 15, concentration 15), ranks coins with a reliable read (≥ $100K OI) first, and shows an **agent trace** with each step and its timing.

All thresholds live in [`lib/config.ts`](lib/config.ts). No LLM writes the numbers; the text is generated from the data, so it can't invent figures.

![Coin brief](docs/screenshots/02-brief.png)

## Venues (Solana only) and the evidence

| Venue (CoinGecko id) | Type | Evidence it is Solana-based |
|---|---|---|
| Phoenix (`phoenix`) | fully onchain | CoinGecko description: "a fully on-chain perpetuals exchange built on Solana by Ellipsis Labs… settles directly on the Solana blockchain". [Docs](https://docs.phoenix.trade/phoenix/margin-and-risk/funding-rate) |
| GMX Perpetuals V2 (Solana) (`gmx-perpetuals-v2-solana`) | fully onchain | CoinGecko description: "a perpetual DEX built on Solana" (gmtrade.xyz). |
| Margin Trade (`margin-trade-futures`) | fully onchain | CoinGecko description: "a fully on-chain perpetuals exchange built on Solana". [Docs](https://docs.margin.trade/introduction): USDC deposits on Solana. |
| Pacifica (`pacifica`) | Solana-settled, offchain matching | [Docs](https://docs.pacifica.fi/trading-on-pacifica/fund-security): funds held on Solana in a Squads multisig vault. |
| BULK (`bulk`) | Solana-settled, offchain matching | [Docs](https://docs.bulk.trade/bulk-exchange/deposits-withdrawals): deposits/withdrawals go through BULK's Solana program. |

Left out: `backpack-futures` (centralized exchange; Solana settlement could not be confirmed).

**Funding units.** CoinGecko's `funding_rate` is % per funding interval. All five venues settle hourly (GMX accrues continuously), so APR = rate × 24 × 365. Cross-check: Pacifica's own API returned `0.0000125` (0.00125%/h) for SOL while CoinGecko showed `0.001`, i.e. %/h rounded to 3 decimals. Because of that rounding, Phoenix/Pacifica/BULK/Margin values move in steps of ~8.8% APR.

## How CoinGecko API is used

CoinGecko is the core data source; without it the app has nothing to analyze.

| Endpoint | Used for |
|---|---|
| `GET /derivatives/exchanges/{id}?include_tickers=unexpired` | funding_rate, open_interest_usd, 24h volume, last price, index basis, last_traded for every perp on each Solana venue |
| `GET /simple/price?ids=…&vs_currencies=usd&include_24hr_change=true&include_last_updated_at=true` | spot price per coin to compute perp-vs-spot basis |
| `GET /coins/list?include_platform=true` | maps Solana token mints in a user's wallet to CoinGecko coin ids |

The key stays server-side in Next.js API routes (header `x-cg-pro-api-key`). CoinGecko data is attributed ("Data: CoinGecko API", linked) everywhere it is shown.

## How Solana is used

- **Solana-only venues**: every funding/OI number comes from perps venues that run on or settle on Solana (table above).
- **Onchain oracle read**: the server calls Solana RPC `getMultipleAccounts` on the Pyth push-oracle accounts for SOL/USD (`7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE`), BTC/USD and ETH/USD, checks the owner program (`rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`) and feed id, decodes price/confidence/publish time, and shows the slot and the gap vs CoinGecko spot.
- **Wallet check (read-only)**: paste an address or connect Phantom. The server reads native SOL (`getBalance`) and SPL + Token-2022 balances (`getTokenAccountsByOwner`), matches mints to CoinGecko ids and shows the crowding read for assets you hold. Nothing is signed.

![Wallet check and agent trace](docs/screenshots/03-wallet-trace.png)

## Run it locally

Requirements: Node 20+.

```bash
git clone <repo-url> solana-perps-funding-agent
cd solana-perps-funding-agent
npm install
cp .env.example .env.local   # then put your CoinGecko Pro API key in COINGECKO_API_KEY
npm run dev                  # http://localhost:3000
```

Production build: `npm run build && npm run start`.

Headless agent run (prints the trace and top reads; needs the app running):

```bash
APP_URL=http://localhost:3000 npm run agent
```

### API routes

| Route | Returns |
|---|---|
| `GET /api/scan` (`?fresh=1` to skip the 30 s memo) | full ranked report, venue status, Pyth reads, agent trace |
| `GET /api/coin/{coingecko-id}` | one coin's brief plus a fresh CoinGecko spot read (`Cache-Control: no-store`) |
| `GET /api/wallet/{solana-address}` | read-only holdings matched to crowding reads (`Cache-Control: no-store`) |

### Environment

| Variable | Required | Notes |
|---|---|---|
| `COINGECKO_API_KEY` | yes | CoinGecko Pro key. Never commit it. |
| `SOLANA_RPC_URL` | no | defaults to `https://api.mainnet-beta.solana.com` |

## Deploy (Netlify)

`netlify.toml` uses `@netlify/plugin-nextjs`. Set `COINGECKO_API_KEY` in Site configuration → Environment variables, then deploy.

## Limits, stated honestly

- Funding precision is limited by CoinGecko's 3-decimal rounding for some venues (see above).
- Wrapped BTC/ETH tokens in a wallet map to their own CoinGecko ids, not to bitcoin/ethereum, so they won't match BTC/ETH perps.
- Low-OI coins are shown but ranked after coins with a reliable read; the UI hides coins under $250K OI by default.

## Screenshots

Taken locally with headless Chrome (`npm run screenshots`) from real data on 12 Dec 2026.

---
Data: [CoinGecko API](https://www.coingecko.com/en/api). Onchain reads: Solana mainnet.
