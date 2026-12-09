/**
 * namespace-registry.ts
 * ────────────────────────
 * The content-addressed @context store from ARCHITECTURE.md §8.2, implemented as
 * what it actually is: a regular pzdb table, not a separate bespoke system. Every
 * vault gets a reserved table — `_namespace_registry` — holding one row per unique
 * inline @context object that vault has ever used, keyed by its content hash.
 *
 * WHY THIS IS JUST A PZDB TABLE, NOT SPECIAL INFRASTRUCTURE:
 *   Because it's a normal table, it gets normal pzdb behavior for free: it syncs
 *   through the same OPFS/Arrow local store and the same push/pull protocol as any
 *   other table. Concretely, that means context RESOLUTION (turning a
 *   "blake3:<hash>" reference back into the real context object) is a local read
 *   against already-synced data — no separate network round trip to an external
 *   CAS service, and it works fully offline once the registry has synced at least
 *   once. This is the practical payoff of not building a bespoke CAS system here.
 *
 * WHY CONTENT-ADDRESSED WRITES ARE NATURALLY CONFLICT-FREE:
 *   A registry row's `id` IS the hash of its content, and (see registerContext
 *   below) its `rev` is derived deterministically from that same hash rather than
 *   randomly generated. Two devices independently registering the identical
 *   context object compute the exact same (id, rev) pair — so when they sync,
 *   `_revs_diff` reports "already have it" and nothing is even re-transmitted, let
 *   alone conflicts. This only holds because registry entries are genuinely
 *   immutable (the content defines the identity) — do not reuse this
 *   deterministic-rev pattern for ordinary mutable documents.
 *
 * SCOPE: one registry per vault, per this project's "maintained in the user's
 * vault" design. If the exact same context is used across multiple vaults, each
 * vault computes and stores its own copy — true cross-vault deduplication isn't
 * built here. Nothing prevents pointing multiple vaults at a shared registry vault
 * later if that becomes worth doing; not built now because it's not yet a known
 * requirement.
 *
 * HASHING LIBRARY — CHANGED FROM THE ORIGINAL DESIGN, WITH A REAL REASON:
 *   The original version of this file used the `blake3` npm package
 *   (`blake3/browser-async`). That package is broken as currently published — I
 *   verified this directly, not by assumption: `blake3@3.0.0`'s own package.json
 *   depends on `blake3-wasm@2.1.7` and `@c4312/blake3-native@2.1.7`, NEITHER of
 *   which was ever published (only 2.1.5/3.0.0 and 3.0.0 exist respectively) — the
 *   install fails outright. Pinning `blake3@2.1.6` (zero declared dependencies)
 *   installs, but its `browser-async.js` imports
 *   `./dist/wasm/web/blake3_js.js` and the plain `browser.js` imports
 *   `./dist/wasm/browser` — NEITHER path exists anywhere in the published package;
 *   the actual .wasm binary is simply not shipped, in any version checked. This is
 *   not a version-pinning problem — the package is broken for browser use as
 *   currently published, full stop.
 *
 *   Switched to `@noble/hashes` (`@noble/hashes/blake3.js`) instead: zero
 *   dependencies, pure JavaScript (no WASM loading step at all — synchronous,
 *   simpler, and one less thing that can fail to load), audited, real BLAKE3
 *   output (verified against known test vectors — see the integration test for
 *   this file). This is a DIFFERENT LIBRARY producing the SAME algorithm's output
 *   — hashes computed here are byte-for-byte identical BLAKE3 hashes to what the
 *   Rust `blake3` crate elsewhere in this system produces for the same input, so
 *   this remains interoperable with the project's existing CAS convention.
 */

import { blake3 } from "@noble/hashes/blake3.js";
import { appendRows, readAllRows } from "./opfs-arrow-store";
import { enqueuePendingWrite } from "./sync-state";
import type { PzdbRow } from "./schema";

export const NAMESPACE_REGISTRY_TABLE = "_namespace_registry";

// ── Canonicalization ─────────────────────────────────────────────────────

/**
 * Produces a stable, sorted-key JSON string for a value, so that two
 * structurally-identical objects with differently-ordered keys hash to the same
 * result. This is NOT full JSON-LD/RDF canonicalization (e.g. URDNA2015) — that
 * solves a harder problem (semantic graph equivalence across different but
 * meaning-equivalent serializations) that we don't need here. We only need
 * exact-structure deduplication of literal @context blocks, which stable key
 * ordering is sufficient for.
 */
export function canonicalizeJson(value: unknown): string {
  return JSON.stringify(sortKeysDeep(value));
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = sortKeysDeep((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

// ── Hashing ──────────────────────────────────────────────────────────────

/** Hashes canonical JSON with BLAKE3 via @noble/hashes (see this file's top
 *  comment for why) — synchronous, no module loading step. */
function hashCanonicalJson(canonical: string): string {
  const bytes = new TextEncoder().encode(canonical);
  const digest = blake3(bytes);
  const hex = Array.from(digest)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `blake3:${hex}`;
}

/** Deterministic rev for a content-addressed row — see this file's top comment on
 *  why determinism (not the usual random-UUID rev) is what makes registry writes
 *  naturally convergent across devices. Reuses the hash itself rather than
 *  generating a second value, since the hash already IS the content fingerprint. */
function deterministicRev(hash: string): string {
  return `1-${hash.replace("blake3:", "")}`;
}

// ── Public API ───────────────────────────────────────────────────────────

/**
 * Registers an inline @context object (or array containing one) in the given
 * vault's namespace registry, returning its `contextRef`. If an identical context
 * has already been registered locally (by this device or a previously-synced
 * write from another device), this is a fast no-op read — it does not write a
 * duplicate row or enqueue a redundant pending write.
 */
export async function registerContext(
  vault: string,
  contextValue: unknown
): Promise<string> {
  const canonical = canonicalizeJson(contextValue);
  const hash = hashCanonicalJson(canonical);
  const tableName = `${vault}__${NAMESPACE_REGISTRY_TABLE}`;
  const rev = deterministicRev(hash);

  const existing = await readAllRows(tableName);
  const alreadyPresent = existing.some((r) => r.id === hash && r.rev === rev);
  if (alreadyPresent) {
    return hash;
  }

  const row: PzdbRow = {
    id: hash,
    rev,
    revGeneration: 1,
    parentRev: null,
    isDeleted: false,
    seq: null,
    type: "NamespaceContextEntry",
    contextRef: null, // a registry entry doesn't itself carry a JSON-LD context
    embedding: null,
    body: JSON.stringify({ context: contextValue, registeredAt: new Date().toISOString() }),
  };

  await appendRows(tableName, [row]);
  await enqueuePendingWrite(tableName, { id: hash, rev, queuedAt: Date.now() });

  return hash;
}

/**
 * Resolves a `contextRef` back into a usable @context value. A plain URL string
 * passes through unchanged (no registry involved — see ARCHITECTURE.md §8.2, this
 * is the common case and was never hashed in the first place). A
 * `"blake3:<hash>"` reference is looked up in the local registry table.
 *
 * Returns null if a content-addressed reference can't be resolved locally — this
 * means the registry entry hasn't synced to this device yet, not that it doesn't
 * exist. Callers should treat null as "not available offline right now," not as
 * "invalid reference," and may want to trigger a sync (see pzdb-resolver.ts's
 * pullDocuments, called against the registry table's own pzdb:// address) before
 * concluding the reference is actually broken.
 */
export async function resolveContext(
  vault: string,
  contextRef: string
): Promise<unknown> {
  if (!contextRef.startsWith("blake3:")) {
    return contextRef; // plain URL string, no registry lookup needed
  }

  const tableName = `${vault}__${NAMESPACE_REGISTRY_TABLE}`;
  const rows = await readAllRows(tableName);
  const entry = rows.find((r) => r.id === contextRef);
  if (!entry) {
    return null;
  }

  const parsed = JSON.parse(entry.body) as { context: unknown };
  return parsed.context;
}
