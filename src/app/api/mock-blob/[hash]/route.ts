/**
 * GET /api/mock-blob/{hash} — download, the counterpart to the upload
 * routes in [...rest]. A separate route file (not a case inside the
 * catch-all) because Next.js only matches a bare `/api/mock-blob/<hash>`
 * (no further segments) against an exact `[hash]/route.ts`, not the
 * `[hash]/[...rest]` catch-all, which requires at least one more segment.
 *
 * Streams the response body via a real ReadableStream in chunks, not one
 * big `Response(bytes)` — so this mock actually exercises the client's
 * streaming read path (downloadBlobToCas / cas.ts's putFromStream)
 * instead of handing back everything in one go, which would pass even if
 * the client-side streaming were silently broken.
 *
 * HONORS `Range: bytes=start-end` — the real thing that makes
 * downloadBlobChunked's parallel ranged download testable at all without
 * the real backend. Returns 206 + Content-Range for a valid range
 * request, or the plain 200 full body when no Range header is present —
 * this is the exact contract downloadBlobChunked's self-adapting first
 * request is designed to probe. THIS is also, deliberately, the
 * reference implementation to hand to whoever applies the real backend
 * diff (BlobSyncController.download): parse Range, slice, respond 206.
 */
import { NextRequest, NextResponse } from "next/server";
import { uploads, assemble } from "../_store";

const STREAM_CHUNK_SIZE = 256 * 1024; // deliberately smaller than upload's 4MB — forces multiple .read() calls

function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let offset = 0;
      function pushNext() {
        if (offset >= bytes.length) {
          controller.close();
          return;
        }
        const end = Math.min(offset + STREAM_CHUNK_SIZE, bytes.length);
        controller.enqueue(bytes.subarray(offset, end));
        offset = end;
        // Yield to the microtask queue between chunks rather than enqueueing
        // everything synchronously — closer to how bytes actually trickle
        // in off a real network response.
        queueMicrotask(pushNext);
      }
      pushNext();
    },
  });
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ hash: string }> }) {
  const { hash } = await params;
  const upload = uploads.get(hash);

  if (!upload || !upload.completed) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  const bytes = assemble(upload);
  const rangeHeader = req.headers.get("range");

  if (!rangeHeader) {
    return new Response(streamOf(bytes), {
      status: 200,
      headers: { "Content-Type": "application/octet-stream", "Content-Length": String(bytes.length) },
    });
  }

  // "bytes=<start>-<end>" — the one form downloadBlobChunked ever sends.
  const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
  if (!match) {
    return NextResponse.json({ error: "unsupported_range" }, { status: 416 });
  }
  const start = Number(match[1]);
  const end = Math.min(Number(match[2]), bytes.length - 1);
  if (start > end || start >= bytes.length) {
    return NextResponse.json({ error: "range_not_satisfiable" }, { status: 416 });
  }

  const slice = bytes.subarray(start, end + 1);
  return new Response(streamOf(slice), {
    status: 206,
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(slice.length),
      "Content-Range": `bytes ${start}-${end}/${bytes.length}`,
      "Accept-Ranges": "bytes",
    },
  });
}
