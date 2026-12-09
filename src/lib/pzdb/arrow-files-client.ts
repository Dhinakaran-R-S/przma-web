/**
 * arrow-files-client.ts
 * ───────────────────────
 * LOCAL EXPERIMENTAL BACKEND ONLY — talks to the ADBC+SQLite spike
 * clone (przma-couchdb-backend/przma_backend, port 4200 locally), NOT
 * the real deployed przma_dev backend. Deliberately kept out of
 * endpoints.ts/realBackendRoutes so it can never be confused with a
 * confirmed-real route on the actual backend — it isn't one yet.
 *
 * This is the one real (non-spike) place in this app that decodes a
 * response as genuine Arrow instead of JSON — see
 * FilesArrowController on the backend. Every other file-list call in
 * this app (files-vault.ts, pzdb-resolver.ts) stays JSON, on purpose;
 * this exists specifically to prove the bulk-read-as-Arrow leg works
 * with real app code, not just a standalone test script.
 */

import { tableFromIPC } from "apache-arrow";

const LOCAL_ARROW_BACKEND = "http://localhost:4200";

export interface ArrowFileRecord {
  id: string;
  name?: string;
  mimeType?: string;
  sizeBytes?: number;
  contentCas?: string;
  createdAt: bigint;
  updatedAt: bigint;
}

/**
 * Fetches this user's file list as real Arrow IPC bytes and decodes
 * it client-side with apache-arrow — no JSON anywhere in this call.
 * `token` is optional only because the local backend's mock-auth mode
 * doesn't require one; a real deployment would always need it.
 */
export async function listFilesAsArrow(token?: string): Promise<ArrowFileRecord[]> {
  const res = await fetch(`${LOCAL_ARROW_BACKEND}/api/v1/files/arrow`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

  if (!res.ok) {
    throw new Error(`listFilesAsArrow: HTTP ${res.status}`);
  }

  const bytes = new Uint8Array(await res.arrayBuffer());
  const table = tableFromIPC(bytes);

  const records: ArrowFileRecord[] = [];
  for (let i = 0; i < table.numRows; i++) {
    const row = table.get(i);
    if (!row) continue;

    const bodyJson = row.body_json as string;
    const body = bodyJson ? (JSON.parse(bodyJson) as Record<string, unknown>) : {};

    records.push({
      id: row.id as string,
      name: body.name as string | undefined,
      mimeType: body.mime_type as string | undefined,
      sizeBytes: body.size_bytes as number | undefined,
      contentCas: body.content_cas as string | undefined,
      createdAt: row.created_at as bigint,
      updatedAt: row.updated_at as bigint,
    });
  }

  return records;
}

/**
 * Writes one record for a given `did`, through the local spike write
 * route — the write-side counterpart to listFilesAsArrow above, real
 * exported app code (not a throwaway script), used to test the
 * per-user write lock from genuine frontend-style calls instead of
 * raw ad-hoc fetch. `did` is a parameter (not the authenticated
 * session's own did) specifically so this can exercise multiple
 * simulated users concurrently — the spike route has no real auth,
 * same caveat as listFilesAsArrow's optional token.
 */
export async function writeSpikeRecord(
  did: string,
  record: Record<string, unknown>,
  table = "adbc_test"
): Promise<{ status: number; ok: boolean }> {
  const res = await fetch(
    `${LOCAL_ARROW_BACKEND}/api/v1/spike/write?did=${encodeURIComponent(did)}&table=${encodeURIComponent(table)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(record),
    }
  );
  return { status: res.status, ok: res.ok };
}
