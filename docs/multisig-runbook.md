# Multisig runbook: upgrade authority + admin

**Status: vault created 2026-12-10, authority transfer pending member drill.**
The 2-of-2 vault exists on devnet (members `CUCo5…` + `6FbDD…`, threshold 2,
`configAuthority` null, funded 0.1 SOL):

- Multisig PDA: `BVew3LqPp4uJzLHRohNDLAuJAunoTkfvncZjqA6GD41x`
- Vault PDA: `HpXAp5szDbBDry9MpmtNBrgpYLtLhB4TeXr64pwV9tEN`

Created via `scripts/multisig-create.ts` (creator = deployer key, not a
member). The upgrade-authority transfer to the vault simulates cleanly.
Remaining before executing transfers: members open the vault in the Squads
UI (devnet) and execute a test proposal (e.g. send a little SOL from the
vault) to prove both keys can sign; then run Step 1 (--execute) and Step 2.

## Why

As of 2026-12-10 a single hot keypair (`HTxNBH1…`) is simultaneously:

- the program **upgrade authority** (loader `ProgramData` account),
- the **`GlobalConfig.admin`** (pause, market caps/status, funding, fees), and
- the **local deployer wallet** (`~/.config/solana/id.json`).

Losing that key bricks upgrades and admin forever; leaking it owns the
protocol (upgrade the program maliciously, or pause/rug via admin). Before any
mainnet launch with real funds, both authorities move to a multisig vault
(Squads) so no single key can act alone.

Verify the current state any time (read-only):

```bash
npx tsx scripts/multisig-preflight.ts
solana program show 9wBnuWTYWciY6CMoabA4n5NzNEhDhVCBvXcnxj9ugR1T --url devnet
```

## Recommended vault shape

- **2-of-3** (or 3-of-5 once there are 5 trusted operators): e.g. two
  hardware-wallet members + the ops lead's key.
- The current deployer hot key may be **one** member, never the only one.
- Members use keys that do not also hold trading/keeper funds.
- Every member has an independent backup of their seed (steel/metal, separate
  locations). A multisig with lost member keys below threshold is bricked by
  design — there is no recovery path, including for us.

## Drill first (devnet rehearsal)

Rehearse the whole handoff on devnet with a throwaway 2-of-2 vault and burner
member keys before touching mainnet authorities:

1. Create the rehearsal vault; note its vault PDA address **from the app/SDK
   output**. Never hand-derive or type a PDA from memory.
2. Fund the vault PDA with a little SOL (`solana transfer <VAULT> 0.5`) so it
   can pay future upgrade fees. Anyone can fund a PDA address.
3. Dry-run then execute the upgrade-authority transfer (below).
4. Execute the config-admin transfer through the vault (below).
5. Confirm the preflight is clean:
   `EXPECTED_MULTISIG_VAULT=<VAULT> STRICT=1 npx tsx scripts/multisig-preflight.ts`
6. Propose and execute a no-op multisig transaction (e.g. pause → unpause via
   `scripts/admin.ts`-equivalent custom tx) to prove members can sign.
7. Optionally redeploy the same program build through the vault
   (upgrade drill) to prove the upgrade path end to end.

Only when the drill passes cleanly, repeat for production.

## Step 1 — transfer the upgrade authority

The loader's `SetUpgradeAuthority` instruction needs only the *current*
authority's signature — the vault does not sign. Our script builds exactly
the transaction the Solana CLI builds (verified against
`solana program set-upgrade-authority --sign-only --dump-transaction-message`
on devnet: discriminant `4`, accounts
`[program_data(w), authority(signer,w), new_authority]`):

```bash
# dry-run: builds + simulates, sends nothing
npx tsx scripts/set-upgrade-authority.ts <VAULT_PDA>

# execute (irreversible without the vault's signature)
CONFIRM_SET_UPGRADE_AUTHORITY=1 \
  npx tsx scripts/set-upgrade-authority.ts <VAULT_PDA> --execute

solana program show <PROGRAM_ID> --url <cluster>   # Authority must now be the vault
```

The script refuses to execute if the signer is not the current authority or
the confirmation env var is missing, and warns if the target looks like a
plain wallet instead of a PDA. Triple-check `<VAULT_PDA>` character by
character before `--execute`: a typo here hands the program to a key nobody
controls.

## Step 2 — transfer the config admin

`transfer_admin` deliberately requires **both** the old and new admin to sign
(prevents typo handovers to uncontrolled addresses). A vault PDA cannot
produce a keypair signature, so this transfer must be executed *through* the
multisig: create a multisig transaction containing the `transfer_admin`
instruction with the vault PDA as `new_admin`, with the old admin key as an
additional signer collected by the multisig tooling, then execute it once the
member threshold approves. This is the step the devnet drill exists to prove
with your Squads version — do not skip the rehearsal for it.

If your multisig tooling cannot collect an additional external signature,
fallback: temporarily transfer admin to a single trusted member key (both
sign — `scripts/admin.ts transfer <member-keypair.json>`), then have the
multisig execute a second `transfer_admin` to the vault where that same
member is both the executing member and the old-admin signer. Either way,
finish with:

```bash
EXPECTED_MULTISIG_VAULT=<VAULT_PDA> STRICT=1 npx tsx scripts/multisig-preflight.ts
# upgrade authority == vault, config admin == vault, no warnings
```

After this point the deployer hot key can no longer upgrade the program or
call admin instructions. That is expected — `anchor deploy` and
`scripts/admin.ts` will (correctly) fail signature checks.

## Day-to-day after the move

- **Upgrades:** deploy the new build to a buffer account with the hot wallet
  (`solana program deploy --buffer …` / `anchor deploy --buffer …`), then
  propose the loader `Upgrade` transaction in the multisig (vault signs),
  approve with threshold, execute. Drill this before you need it.
- **Admin ops** (pause, caps, status, funding, fees): propose via the
  multisig as custom transactions, same as `scripts/admin.ts` builds them
  today. Keep `scripts/admin.ts` for devnet/dry-runs only.
- **Emergencies:** pause is still admin-gated, so an incident now needs
  threshold signatures to halt. Choose members who can actually assemble
  quickly; rehearse the members' response time, not just the happy path.

## Recovery notes

- There is deliberately **no** backdoor: if threshold members are lost, the
  program can never be upgraded or paused again. Member key backups are part
  of the setup, not an afterthought.
- If a member key is compromised *before* threshold is met by attackers,
  rotate that member out through the multisig immediately (Squads member
  rotation), then re-run the preflight.
- Keep the drill vault's burner keys documented separately from production
  members; never reuse drill keys in production.
