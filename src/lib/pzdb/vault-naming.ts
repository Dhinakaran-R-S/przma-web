/**
 * The one place that turns a `did` into a pzdb vault name — was duplicated
 * identically in VaultContainer.tsx and NotesContainer.tsx; centralized so
 * activity-log/SyncStatusBar (and anything else that needs to address a
 * user's own vault) can't drift from what those two already use.
 *
 * `did` values contain `:` and other characters not necessarily safe as an
 * OPFS table-name component, so it's sanitized the same way the Rust backend
 * sanitizes DIDs for filesystem paths (PlatformCas::cas_root, cas.rs) — for
 * consistency with that existing convention, not a new one.
 */
export function vaultNameFor(did: string): string {
  return `vault_${did.replace(/:/g, "_")}`;
}
