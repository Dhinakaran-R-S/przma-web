// Placeholder — the Vault mode is PRZMA's existing LiGHT Moments /
// Vault surface. Wire to the real Vault UI when integrating; see
// ARCHITECTURE.md section 5 (the worked Vault example) for how it
// should write to the shared activity stream once it has a backend.
export default function VaultMode({ circleId }: { circleId: string }) {
  return <div className="vault-mode">Vault mode placeholder (circle: {circleId})</div>;
}
