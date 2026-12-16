'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import CanvasScreen, { type CanvasEntry } from './CanvasScreen';
import StudioPanel from './StudioPanel';
import * as canvasVault from '@/lib/pzdb/canvas-vault';
import type { CanvasItem } from '@/lib/pzdb/canvas-vault';
import * as filesVault from '@/lib/pzdb/files-vault';
import type { FileRecord } from '@/lib/pzdb/files-vault';
import { logActivitySafely } from '@/lib/pzdb/activity-log';
import { vaultNameFor } from '@/lib/pzdb/vault-naming';
import FileTile from '../files/FileTile';
import { formatBytes } from '../vault/fileUtils';
import './canvas.css';
import { fileLabel } from '@/lib/note-action';

/**
 * Wires CanvasScreen to canvas-vault.ts + files-vault.ts — same split as
 * VaultContainer/VaultScreen. Personal/core-space only for now: every
 * placement, upload, and file lookup here uses SPACE = 'core'. Collaborative
 * canvas (circle/commons, live via Yjs + Phoenix Channels) is a deliberately
 * separate follow-up — see PZDB_SYNC_NOTES.md.
 */
const SPACE: filesVault.FileSpace = 'core';
const CARD_W = 200;
const CARD_H = 200;
const GRID_GAP = 24;
const GRID_COLS = 5;

function nextGridPosition(count: number): { x: number; y: number } {
  const col = count % GRID_COLS;
  const row = Math.floor(count / GRID_COLS);
  return { x: 40 + col * (CARD_W + GRID_GAP), y: 40 + row * (CARD_H + GRID_GAP) };
}

export default function CanvasContainer({ did, token }: { did: string; token?: string }) {
  const VAULT = vaultNameFor(did);
  const [items, setItems] = useState<CanvasItem[]>([]);
  const [fileById, setFileById] = useState<Record<string, FileRecord>>({});
  const [status, setStatus] = useState('loading');
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState({ current: 0, total: 0, fileName: '' });
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerFiles, setPickerFiles] = useState<FileRecord[]>([]);
  const [studioEntry, setStudioEntry] = useState<CanvasEntry | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    const [placed, records] = await Promise.all([canvasVault.listItems(VAULT), filesVault.listFiles(VAULT, SPACE)]);
    setItems(placed);
    setFileById(Object.fromEntries(records.map((r) => [r.id, r])));
  }, [VAULT]);

  useEffect(() => {
    refresh().then(() => setStatus('ready'));
  }, [refresh]);

  const placeFile = useCallback(
    async (file: FileRecord) => {
      const { x, y } = nextGridPosition(items.length);
      const item = await canvasVault.placeItem(VAULT, did, file.id, x, y, CARD_W, CARD_H);
      logActivitySafely(VAULT, { type: 'Create', summary: `Placed ${fileLabel(file)} on canvas`, objectType: 'CanvasItem', objectId: item.id, actor: did });
      await refresh();
    },
    [VAULT, did, items.length, refresh]
  );

  const uploadAndPlace = useCallback(
    async (fileList: File[]) => {
      const blocked = await filesVault.addBlockedReason(VAULT, did);
      if (blocked) {
        window.alert(blocked);
        return;
      }
      setIsUploading(true);
      for (let i = 0; i < fileList.length; i++) {
        const f = fileList[i];
        setUploadProgress({ current: i + 1, total: fileList.length, fileName: f.name });
        const record = await filesVault.addFileFromBlob(VAULT, did, f.name, '/', SPACE, f);
        logActivitySafely(VAULT, { type: 'Upload', summary: `Uploaded ${fileLabel(record)}`, objectType: 'FileRecord', objectId: record.id, actor: did });
        await placeFile(record);
      }
      setIsUploading(false);

      // Fire-and-forget blob push, same reasoning as VaultContainer.syncPendingBlobs —
      // local write already succeeded, a failed push here just retries later.
      void filesVault.syncPendingFileBlobs(VAULT, did, token);
    },
    [VAULT, did, token, placeFile]
  );

  const onBrowse = () => fileInputRef.current?.click();

  const onFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const chosen = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (chosen.length > 0) await uploadAndPlace(chosen);
  };

  const onAddFromVault = async () => {
    const records = await filesVault.listFiles(VAULT, SPACE);
    const placedIds = new Set(items.map((it) => it.fileId));
    setPickerFiles(records.filter((r) => !placedIds.has(r.id)));
    setPickerOpen(true);
  };

  const onPickFile = async (file: FileRecord) => {
    setPickerOpen(false);
    await placeFile(file);
  };

  const onMove = async (item: CanvasItem, x: number, y: number) => {
    // Optimistic — the drag already shows the new position; this just
    // persists it. A stale rev here means another device moved this same
    // item since our last refresh, so refetch and retry once rather than
    // clobbering with a parentRev pzdb no longer recognizes.
    try {
      await canvasVault.moveItem(VAULT, item, x, y);
    } catch (err) {
      console.warn('canvas: move failed, refreshing and retrying once', err);
      const fresh = (await canvasVault.listItems(VAULT)).find((it) => it.id === item.id);
      if (fresh) await canvasVault.moveItem(VAULT, fresh, x, y);
    }
    await refresh();
  };

  const onRemove = async (item: CanvasItem) => {
    await canvasVault.removeItem(VAULT, item);
    const file = fileById[item.fileId];
    logActivitySafely(VAULT, { type: 'Delete', summary: `Removed ${fileLabel(file)} from canvas`, objectType: 'CanvasItem', objectId: item.id, actor: did });
    await refresh();
  };

  const onOpen = async (file: FileRecord) => {
    try {
      const { content, record } = await filesVault.getFile(VAULT, file.id);
      const blob = new Blob([content as BlobPart], { type: record.mimeType });
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank');
    } catch (err) {
      window.alert(err instanceof Error ? err.message : String(err));
    }
  };

  const entries: CanvasEntry[] = items.map((item) => ({ item, file: fileById[item.fileId] ?? null }));

  return (
    <div style={{ height: '100%' }}>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        onChange={onFileInputChange}
        data-testid="canvas-file-input"
      />
      <CanvasScreen
        entries={entries}
        status={status}
        isUploading={isUploading}
        uploadProgress={uploadProgress}
        onBrowse={onBrowse}
        onDropFiles={uploadAndPlace}
        onAddFromVault={onAddFromVault}
        onMove={onMove}
        onRemove={onRemove}
        onOpen={onOpen}
        onEdit={(entry) => setStudioEntry(entry)}
      />

      {studioEntry && (
        <StudioPanel
          vault={VAULT}
          did={did}
          entry={studioEntry}
          onClose={() => setStudioEntry(null)}
          onSaved={refresh}
          onRemoveFromCanvas={() => onRemove(studioEntry.item)}
        />
      )}

      {pickerOpen && (
        <div className="canvas-picker-backdrop" onClick={() => setPickerOpen(false)}>
          <div className="canvas-picker" onClick={(e) => e.stopPropagation()}>
            <div className="canvas-picker-title">Add from Vault</div>
            {pickerFiles.length === 0 ? (
              <div className="canvas-picker-empty">Every file in your vault is already on the canvas.</div>
            ) : (
              pickerFiles.map((f) => (
                <div key={f.id} className="canvas-picker-item" onClick={() => onPickFile(f)}>
                  <FileTile name={f.name} mime={f.mimeType} cacheKey={`canvas:${f.id}`} />
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</span>
                  <span style={{ fontSize: 11, opacity: 0.6 }}>{formatBytes(f.sizeBytes)}</span>
                </div>
              ))
            )}
            <button type="button" className="canvas-picker-close" onClick={() => setPickerOpen(false)}>
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
