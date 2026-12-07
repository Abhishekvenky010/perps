# Deploying the frontend

The program is already live on devnet. Only the Next.js app needs a host, and it
talks to the cluster directly from the browser — there is no backend to run.

Everything below assumes the repository root is `perpPrime/`.

## Vercel (recommended)

The app lives in `app/prime-frontend`. Vercel detects the pnpm workspace and the
Next.js app automatically.

```bash
npx vercel login          # once
cd app/prime-frontend
npx vercel --prod
```

When prompted:

- **Framework:** Next.js
- **Root directory:** `app/prime-frontend` (if you start from the repo root)
- **Build command / output:** leave the defaults

### Environment variables

Set these in **Project → Settings → Environment Variables** (Production and
Preview) and redeploy:

| Name | Value | Why |
| --- | --- | --- |
| `NEXT_PUBLIC_RPC_URL` | `https://devnet.helius-rpc.com/?api-key=...` | The landing page and terminal poll accounts every few seconds. The public devnet RPC works but rate-limits. This value is inlined at build time. |
| `FAUCET_RPC_URL` | `https://api.devnet.solana.com` | Server-side faucet. Keep it on a reachable endpoint. |
| `WALLET_SECRET_KEY` | `[12,34,...]` (contents of the mint-authority keypair JSON) | Lets the hosted faucet mint test USDC. **Devnet only.** Without it the faucet returns an error; trading still works if the wallet already has collateral. |

Do not add `WALLET_SECRET_KEY` if you do not want a hosted mint authority — the
rest of the app works without the faucet.

### Verified build

```bash
pnpm install --frozen-lockfile
pnpm --filter prime-frontend lint
pnpm --filter prime-frontend build
```

## Ephemeral public URL (no account)

For a quick live link during judging, tunnel the local server:

```bash
pnpm --filter prime-frontend dev        # or: pnpm --filter prime-frontend start
npx localtunnel --port 3000             # or: cloudflared tunnel --url http://localhost:3000
```

This only works while this machine, the Next.js server, the Pyth keeper, the
cranker and the market maker are running. Use Vercel for anything durable.

## What judges need running

| Component | Command | Notes |
| --- | --- | --- |
| Pyth keeper | `npx tsx keeper/pyth-keeper.ts` | Refreshes the push-oracle PDA. Without it the program rejects prices older than 60s. |
| Cranker | `npx tsx keeper/cranker.ts` | Matches queued orders and settles fills. |
| Market maker | `npx tsx keeper/market-maker.ts` | Three levels per side around the Pyth mark. |
| Liquidator | `npx tsx keeper/liquidator.ts` | Permissionless; idles unless a position is under maintenance. |
| Frontend | `pnpm --filter prime-frontend start` | `/` is the landing page, `/app` the terminal. |

`pnpm demo` starts all of the bots and the dev frontend together.
