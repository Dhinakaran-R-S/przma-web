/**
 * In-memory mock of the CouchDB-protocol endpoints pzdb-sync-client.ts talks to
 * (_revs_diff, _bulk_docs, _changes, GET doc-by-rev). This is a TEST DOUBLE, not a
 * real backend implementation — it exists only so pzdb-sync-client.ts's fetch/retry
 * logic can be exercised against real HTTP round trips before the real Phoenix
 * endpoints exist. See IMPLEMENTATION-GUIDE.md step 3: validating the client
 * against a mock is the recommended order, independent of when the real server
 * lands.
 *
 * State lives in a module-level Map, so it persists across requests within one dev
 * server process but resets on server restart / hot-reload of this module — fine
 * for a test double, not for anything real.
 */
import { NextRequest, NextResponse } from "next/server";

type StoredRev = {
  rev: string;
  deleted: boolean;
  revisions: { start: number; ids: string[] };
  fields: Record<string, unknown>;
};

type DocEntry = {
  revs: Map<string, StoredRev>;
  latestRev: string;
  lastSeq: number;
};

type TableStore = {
  docs: Map<string, DocEntry>;
  seqCounter: number;
};

const stores = new Map<string, TableStore>();

function getStore(table: string): TableStore {
  let store = stores.get(table);
  if (!store) {
    store = { docs: new Map(), seqCounter: 0 };
    stores.set(table, store);
  }
  return store;
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ table: string; rest: string[] }> }
) {
  const { table, rest } = await params;
  const store = getStore(table);
  const op = rest[0];

  if (op === "_revs_diff") {
    const body = (await req.json()) as Record<string, string[]>;
    const result: Record<string, { missing: string[] }> = {};
    for (const [id, revs] of Object.entries(body)) {
      const doc = store.docs.get(id);
      const missing = revs.filter((r) => !doc?.revs.has(r));
      if (missing.length > 0) {
        result[id] = { missing };
      }
    }
    return NextResponse.json(result);
  }

  if (op === "_bulk_docs") {
    const body = (await req.json()) as {
      docs: Array<
        Record<string, unknown> & {
          _id: string;
          _rev: string;
          _deleted?: boolean;
          _revisions?: { start: number; ids: string[] };
        }
      >;
    };

    for (const doc of body.docs) {
      const { _id, _rev, _deleted, _revisions, ...fields } = doc;
      let entry = store.docs.get(_id);
      if (!entry) {
        entry = { revs: new Map(), latestRev: _rev, lastSeq: 0 };
        store.docs.set(_id, entry);
      }
      if (!entry.revs.has(_rev)) {
        entry.revs.set(_rev, {
          rev: _rev,
          deleted: Boolean(_deleted),
          revisions: _revisions ?? { start: 1, ids: [] },
          fields,
        });
      }
      // Simplified conflict resolution for a test double: highest generation wins.
      const currentGen = Number(entry.latestRev.split("-")[0]);
      const newGen = Number(_rev.split("-")[0]);
      if (newGen >= currentGen) {
        entry.latestRev = _rev;
      }
      store.seqCounter += 1;
      entry.lastSeq = store.seqCounter;
    }

    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: `unknown op ${op}` }, { status: 400 });
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ table: string; rest: string[] }> }
) {
  const { table, rest } = await params;
  const store = getStore(table);
  const url = new URL(req.url);

  if (rest[0] === "_changes") {
    const since = Number(url.searchParams.get("since") ?? "0");
    const results: Array<{ seq: number; id: string; changes: Array<{ rev: string }> }> = [];
    let lastSeq = since;

    const sorted = Array.from(store.docs.entries())
      .filter(([, entry]) => entry.lastSeq > since)
      .sort((a, b) => a[1].lastSeq - b[1].lastSeq);

    for (const [id, entry] of sorted) {
      results.push({ seq: entry.lastSeq, id, changes: [{ rev: entry.latestRev }] });
      lastSeq = Math.max(lastSeq, entry.lastSeq);
    }

    return NextResponse.json({ results, last_seq: lastSeq });
  }

  // Doc-by-rev fetch: GET /:docid?revs=true&rev=X
  const docId = decodeURIComponent(rest[0]);
  const rev = url.searchParams.get("rev");
  const entry = store.docs.get(docId);
  const stored = rev ? entry?.revs.get(rev) : undefined;

  if (!entry || !stored) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  return NextResponse.json({
    _id: docId,
    _rev: stored.rev,
    _deleted: stored.deleted || undefined,
    _revisions: stored.revisions,
    ...stored.fields,
  });
}
