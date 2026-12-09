/**
 * In-memory mock of the CHUNKED, RESUMABLE blob-upload endpoints. A test
 * double so the client protocol can be fully proven before any backend work
 * exists — exactly the same approach used for the pzdb sync endpoints in
 * ../mock-pzdb/.
 *
 * Implements the three routes the real backend will need:
 *   POST /api/mock-blob/{hash}/chunk/{index}   upload one chunk (octet-stream)
 *   GET  /api/mock-blob/{hash}/status          which chunks have landed
 *   POST /api/mock-blob/{hash}/complete        assemble + verify full BLAKE3
 *
 * This mock genuinely VERIFIES: /complete reassembles the chunks in order and
 * recomputes BLAKE3 over the result, rejecting a mismatch. That makes the test
 * meaningful — a chunking bug that reorders or corrupts bytes fails here rather
 * than silently "passing".
 *
 * State is a module-level Map: persists across requests in one dev-server
 * process, resets on restart. Fine for a test double, not for anything real.
 */
import { NextRequest, NextResponse } from "next/server";
import { blake3 } from "@noble/hashes/blake3.js";
import { uploads, getUpload } from "../../_store";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ hash: string; rest: string[] }> }
) {
  const { hash, rest } = await params;
  const [op, arg] = rest;
  const upload = getUpload(hash);

  if (op === "chunk") {
    const index = Number(arg);
    if (!Number.isInteger(index) || index < 0) {
      return NextResponse.json({ error: "bad chunk index" }, { status: 400 });
    }

    // Optional: a caller may declare the expected total so /status can report
    // progress meaningfully before /complete is ever called.
    const declaredTotal = req.headers.get("x-total-chunks");
    if (declaredTotal) upload.totalChunks = Number(declaredTotal);

    const body = new Uint8Array(await req.arrayBuffer());
    upload.chunks.set(index, body);

    return NextResponse.json({
      ok: true,
      index,
      received: upload.chunks.size,
      totalChunks: upload.totalChunks,
    });
  }

  if (op === "complete") {
    const total = upload.totalChunks ?? upload.chunks.size;

    // Every chunk index 0..total-1 must be present — a gap means the client
    // thinks it finished when it didn't.
    const missing: number[] = [];
    for (let i = 0; i < total; i++) {
      if (!upload.chunks.has(i)) missing.push(i);
    }
    if (missing.length > 0) {
      return NextResponse.json(
        { error: "incomplete", missing },
        { status: 409 }
      );
    }

    // Reassemble IN INDEX ORDER — not insertion order, so out-of-order or
    // parallel chunk uploads still produce the correct file.
    let totalBytes = 0;
    for (let i = 0; i < total; i++) totalBytes += upload.chunks.get(i)!.length;
    const assembled = new Uint8Array(totalBytes);
    let offset = 0;
    for (let i = 0; i < total; i++) {
      const c = upload.chunks.get(i)!;
      assembled.set(c, offset);
      offset += c.length;
    }

    const actualHash = Array.from(blake3(assembled))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

    if (actualHash !== hash) {
      return NextResponse.json(
        { error: "hash_mismatch", expected: hash, actual: actualHash },
        { status: 422 }
      );
    }

    upload.completed = true;
    return NextResponse.json({ ok: true, hash: actualHash, sizeBytes: totalBytes });
  }

  return NextResponse.json({ error: `unknown op ${op}` }, { status: 400 });
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ hash: string; rest: string[] }> }
) {
  const { hash, rest } = await params;
  const [op] = rest;

  if (op === "status") {
    const upload = uploads.get(hash);
    if (!upload) {
      return NextResponse.json({ received: [], totalChunks: null, completed: false });
    }
    return NextResponse.json({
      received: Array.from(upload.chunks.keys()).sort((a, b) => a - b),
      totalChunks: upload.totalChunks,
      completed: upload.completed,
    });
  }

  return NextResponse.json({ error: `unknown op ${op}` }, { status: 400 });
}

/** Test-only: wipe an upload so a test can simulate starting over. */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ hash: string; rest: string[] }> }
) {
  const { hash } = await params;
  uploads.delete(hash);
  return NextResponse.json({ ok: true });
}
