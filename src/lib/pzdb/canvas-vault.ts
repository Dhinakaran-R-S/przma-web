/**
 * canvas-vault.ts
 * ─────────────────
 * Data layer for the personal/core-space Canvas — a free-form board where a
 * user places files from their own vault (core space only; collaborative
 * circle/commons canvases are a deferred follow-up needing Yjs + Phoenix
 * Channels, per the agreed scope split).
 *
 * A CanvasItem does NOT duplicate file metadata — it's a thin placement
 * record (`fileId` + position/size) that references an existing FileRecord
 * in the same vault's `files` table, same "reference, don't embed" pattern
 * activity-log.ts uses for actor/object. Deleting a canvas item removes the
 * placement only; the underlying file and its blob are untouched (removal
 * from the canvas is not the same as deleting the file — that's still done
 * from Vault).
 *
 * Stored as ordinary pzdb documents (table "canvas_items") in the `core`
 * space's vault, so it rides the existing CouchDB-protocol sync path with no
 * new backend work — same reasoning as everywhere else local-first data is
 * added in this codebase.
 */

import { readDocuments, writeDocument, deleteDocument } from "./pzdb-resolver";

export interface CanvasItem {
  id: string;
  rev: string;
  did: string;
  fileId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  // Video-only playback range mark, in seconds — deliberately NOT a
  // re-encode: the underlying file is untouched, this just clamps preview
  // playback to [trimStart, trimEnd]. See StudioPanel/VideoEditor.
  trimStart: number | null;
  trimEnd: number | null;
  createdAt: string;
  updatedAt: string;
}

function canvasAddress(vault: string): string {
  return `pzdb://${vault}/canvas_items`;
}

const DEFAULT_WIDTH = 200;
const DEFAULT_HEIGHT = 200;

/** Places a file onto the canvas at a given position — mirrors persistRecord's
 *  shape in files-vault.ts (new doc, no expectedParentRev). */
export async function placeItem(
  vault: string,
  did: string,
  fileId: string,
  x: number,
  y: number,
  width: number = DEFAULT_WIDTH,
  height: number = DEFAULT_HEIGHT
): Promise<CanvasItem> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const body = { did, fileId, x, y, width, height, trimStart: null, trimEnd: null, createdAt: now, updatedAt: now };
  const { rev } = await writeDocument(canvasAddress(vault), id, { type: "CanvasItem", ...body });
  return { id, rev, ...body };
}

/** Moves/resizes an existing canvas item — a new revision, same document id. */
export async function moveItem(
  vault: string,
  item: CanvasItem,
  x: number,
  y: number,
  width: number = item.width,
  height: number = item.height
): Promise<CanvasItem> {
  const updatedAt = new Date().toISOString();
  const body = {
    did: item.did,
    fileId: item.fileId,
    x,
    y,
    width,
    height,
    trimStart: item.trimStart,
    trimEnd: item.trimEnd,
    createdAt: item.createdAt,
    updatedAt,
  };
  const { rev } = await writeDocument(canvasAddress(vault), item.id, { type: "CanvasItem", ...body }, item.rev);
  return { id: item.id, rev, ...body };
}

/** Sets (or clears, passing nulls) a video item's playback trim range. */
export async function setTrim(
  vault: string,
  item: CanvasItem,
  trimStart: number | null,
  trimEnd: number | null
): Promise<CanvasItem> {
  const updatedAt = new Date().toISOString();
  const body = {
    did: item.did,
    fileId: item.fileId,
    x: item.x,
    y: item.y,
    width: item.width,
    height: item.height,
    trimStart,
    trimEnd,
    createdAt: item.createdAt,
    updatedAt,
  };
  const { rev } = await writeDocument(canvasAddress(vault), item.id, { type: "CanvasItem", ...body }, item.rev);
  return { id: item.id, rev, ...body };
}

/** Removes a placement from the canvas — does not touch the underlying file. */
export async function removeItem(vault: string, item: CanvasItem): Promise<void> {
  await deleteDocument(canvasAddress(vault), item.id, item.rev);
}

/** Lists every item currently placed on this vault's canvas. */
export async function listItems(vault: string): Promise<CanvasItem[]> {
  const docs = await readDocuments(canvasAddress(vault));
  return docs.map((d) => ({
    id: d.id,
    rev: d.rev as string,
    did: (d.did as string) ?? "",
    fileId: (d.fileId as string) ?? "",
    x: (d.x as number) ?? 0,
    y: (d.y as number) ?? 0,
    width: (d.width as number) ?? DEFAULT_WIDTH,
    height: (d.height as number) ?? DEFAULT_HEIGHT,
    trimStart: (d.trimStart as number | null) ?? null,
    trimEnd: (d.trimEnd as number | null) ?? null,
    createdAt: (d.createdAt as string) ?? "",
    updatedAt: (d.updatedAt as string) ?? "",
  }));
}
