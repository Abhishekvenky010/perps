# perpPrime terminal

Next.js 16 trading UI for the perpPrime devnet deployment.

```bash
# from the repository root
pnpm --filter prime-frontend dev
# or start the keepers too
pnpm demo
```

The app reads the deployed program, market and vault addresses from
[`lib/devnet.json`](lib/devnet.json), decodes accounts with the pruned Anchor
IDL in [`lib/perp_idl.json`](lib/perp_idl.json), and talks to devnet through the
RPC in `lib/perp.ts` (override with `NEXT_PUBLIC_RPC_URL`).

Key surfaces:

- `components/terminal.tsx` — page shell, wallet wiring, live Pyth polling
- `components/trade-form.tsx` — long/short, margin, 1–10x leverage, liq estimate
- `components/account-panel.tsx` — collateral, position, PnL, health, close
- `lib/perp.ts` — Anchor client, PDAs, deposit/withdraw/order/close helpers
- `app/api/faucet/route.ts` — devnet USDC mint + SOL airdrop

See the [repository README](../README.md) for architecture, deployed addresses
and the demo script.
