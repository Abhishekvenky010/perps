/**
 * Anchor emits every `#[account]` struct into the IDL, but our raw zero-copy
 * queues (EventQueueAccount, RequestQueueAccount, OpenOrdersAccount) reference
 * bytemuck structs that are intentionally not part of the IDL type system.
 * The JavaScript coder refuses to build an IDL with dangling type references,
 * so we drop those account definitions after every build. They are still usable
 * as instruction accounts (the instruction account lists are untouched) —
 * clients just decode them with their own layout, which is what a bounded
 * on-chain orderbook needs anyway.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const path = join("target", "idl", "perp_prime.json");
const idl = JSON.parse(readFileSync(path, "utf8"));
const drop = new Set([
  "EventQueueAccount",
  "RequestQueueAccount",
  "OpenOrdersAccount",
]);

idl.accounts = (idl.accounts ?? []).filter((a) => !drop.has(a.name));
idl.types = (idl.types ?? []).filter((t) => !drop.has(t.name));

writeFileSync(path, JSON.stringify(idl, null, 2));
console.log(
  `pruned ${[...drop].join(", ")} from IDL (${idl.accounts.length} accounts, ${idl.instructions.length} instructions)`
);
