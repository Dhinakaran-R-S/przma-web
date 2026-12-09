/**
 * Shared in-memory state between the upload routes ([hash]/[...rest]) and
 * the download route ([hash]) — both need to see the SAME completed
 * uploads, so this can't be module-local to either route file.
 */

export type Upload = {
  chunks: Map<number, Uint8Array>;
  totalChunks: number | null;
  completed: boolean;
};

export const uploads = new Map<string, Upload>();

export function getUpload(hash: string): Upload {
  let u = uploads.get(hash);
  if (!u) {
    u = { chunks: new Map(), totalChunks: null, completed: false };
    uploads.set(hash, u);
  }
  return u;
}

/** Reassembles a completed upload's chunks in index order — the same
 *  logic the /complete handler uses, factored out so the download route
 *  can produce identical bytes without duplicating it. */
export function assemble(upload: Upload): Uint8Array {
  const total = upload.totalChunks ?? upload.chunks.size;
  let totalBytes = 0;
  for (let i = 0; i < total; i++) totalBytes += upload.chunks.get(i)!.length;
  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (let i = 0; i < total; i++) {
    const c = upload.chunks.get(i)!;
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}
