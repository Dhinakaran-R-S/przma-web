import { useState, useEffect, useRef, useCallback } from 'react';
import { check as checkForUpdate } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import ShareDialog from './ShareDialog';
import Auth, { AuthResult } from './Auth';
import Account from './Account';
import Circles, { CircleDeepLink } from './Circles';

import AppHeader from './mobile/AppHeader';
import SideNav, { OliTab } from './mobile/SideNav';
import Drawer, { DrawerAction } from './mobile/Drawer';
import HomeScreen from './mobile/HomeScreen';
import VaultScreen from './mobile/VaultScreen';
import CommonsScreen from './mobile/CommonsScreen';
import CreateScreen from './mobile/CreateScreen';
import ChatScreen from './mobile/ChatScreen';
import Placeholder from './mobile/Placeholder';
import { FileRecord, getFileIcon, isImageFile, basenameOf } from './mobile/fileUtils';
import { getSocket, joinNotificationChannel, type Channel } from './mobile/socket';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification';

// ─── Tauri global type ───────────────────────────────────────────────────────
declare global {
  interface Window {
    __TAURI__?: {
      core: {
        invoke: (cmd: string, args?: any) => Promise<any>;
        convertFileSrc: (path: string, protocol?: string) => string;
      };
      event: {
        listen: (event: string, handler: (e: { payload: any }) => void) => Promise<() => void>;
      };
    };
  }
}

interface Toast {
  id: number;
  text: string;
  type: 'success' | 'error' | 'info';
  exiting?: boolean;
  onClick?: () => void;
}

// The Vault (Core) is the only file space managed at the App level; Circles
// manage their own per-circle spaces internally.
const VAULT_SPACE = 'core';

let toastId = 0;

// ═════════════════════════════════════════════════════════════════════════════
// MAIN APP — Oli mobile shell (full-width responsive) over the PRZMA backend
// ═════════════════════════════════════════════════════════════════════════════

export default function App() {
  // ─── Shell state ───────────────────────────────────────────────────────────
  const [tab, setTab] = useState<OliTab>('oli');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [overlay, setOverlay] = useState<'account' | 'settings' | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    (localStorage.getItem('przma_theme') as 'dark' | 'light') || 'light'
  );
  const [isOnline, setIsOnline] = useState(true);
  const [did, setDid] = useState(() => localStorage.getItem('przma_api_did') ?? '');

  // ─── Auth state ────────────────────────────────────────────────────────────
  const [authToken, setAuthToken] = useState(() => localStorage.getItem('przma_api_token') ?? '');
  const [authNickname, setAuthNickname] = useState(() => localStorage.getItem('przma_api_nickname') ?? '');
  const [authDid, setAuthDid] = useState(() => localStorage.getItem('przma_api_did') ?? '');
  const isAuthenticated = !!authToken;
  // A token restored from localStorage was never actually checked against the
  // server — it just means SOME login once succeeded, possibly a long time
  // ago, possibly against a server that's since gone down or revoked it. This
  // gates rendering the real app until that's confirmed live, instead of
  // showing "signed in" for a session that's actually dead.
  const [sessionVerifying, setSessionVerifying] = useState(() => !!localStorage.getItem('przma_api_token'));

  // ─── File / vault state ────────────────────────────────────────────────────
  const [files, setFiles] = useState<FileRecord[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState({ current: 0, total: 0, fileName: '' });
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [filesForShare, setFilesForShare] = useState<FileRecord[]>([]);
  const [filePreview, setFilePreview] = useState<{ name: string; src: string; type: string } | null>(null);
  const [inboxUnread, setInboxUnread] = useState(0);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const loadReqRef = useRef(0);

  // ─── Theme: mirror onto documentElement (feature components read its vars)
  //     and onto the .oli-app root (mobile design vars). ───────────────────────
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('przma_theme', theme);
  }, [theme]);

  const tabRef = useRef(tab);
  useEffect(() => { tabRef.current = tab; }, [tab]);

  // ─── Load DID from backend ─────────────────────────────────────────────────
  useEffect(() => {
    if (window.__TAURI__) {
      window.__TAURI__.core.invoke('get_did').then((d: string) => { if (d) setDid(d); }).catch(() => {});
    }
  }, []);

  // ─── Load vault files when entering the Vault tab ──────────────────────────
  useEffect(() => {
    if (tab === 'vault') { loadFiles(); loadSharedMap(); }
  }, [tab]);

  // ─── Toast helpers ─────────────────────────────────────────────────────────
  const addToast = useCallback((text: string, type: Toast['type'], onClick?: () => void) => {
    const id = ++toastId;
    setToasts((prev) => [...prev, { id, text, type, onClick }]);
    setTimeout(() => {
      setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, exiting: true } : t)));
      setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 300);
    }, 4000);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, exiting: true } : t)));
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 300);
  }, []);

  const addToastRef = useRef(addToast);
  useEffect(() => { addToastRef.current = addToast; }, [addToast]);

  // ─── Connectivity ──────────────────────────────────────────────────────────
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    const setup = async () => {
      if (!window.__TAURI__) return;
      try {
        unlisten = await window.__TAURI__.event.listen('connectivity-changed', (event: { payload: boolean }) => {
          const online = event.payload;
          setIsOnline(online);
          addToastRef.current(online ? 'Back online — syncing files' : 'Backend unreachable — working offline', online ? 'success' : 'error');
        });
      } catch (e) {
        console.warn('Tauri event listener failed:', e);
      }
    };
    setup();
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => { unlisten?.(); window.removeEventListener('online', goOnline); window.removeEventListener('offline', goOffline); };
  }, []);

  // ─── Load files ────────────────────────────────────────────────────────────
  const loadFiles = async () => {
    const reqId = ++loadReqRef.current;
    try {
      if (window.__TAURI__) {
        const data = await window.__TAURI__.core.invoke('list_files', { space: VAULT_SPACE });
        if (reqId !== loadReqRef.current) return;
        setFiles(data.files || []);
      }
    } catch (err) {
      if (reqId !== loadReqRef.current) return;
      addToast(`Failed to load files: ${(err as Error)?.message || String(err)}`, 'error');
    }
  };

  // list_my_circles returns lean circle_members rows with no "name" field
  // (only the separate circles-table row from get_circle has that) — shared
  // by every place here that needs a circle's display name, so a name is
  // only ever fetched once per circle for the life of the session instead of
  // on every 30s poll.
  const circleNameCacheRef = useRef<Record<string, string>>({});
  const resolveCircleName = useCallback(async (circleId: string): Promise<string> => {
    if (circleNameCacheRef.current[circleId]) return circleNameCacheRef.current[circleId];
    try {
      const full: any = await window.__TAURI__?.core.invoke('get_circle', { circleId });
      const name = full?.name || full?.circle_name || full?.title || `Circle ${circleId.slice(0, 8)}`;
      circleNameCacheRef.current[circleId] = name;
      return name;
    } catch {
      return `Circle ${circleId.slice(0, 8)}`;
    }
  }, []);

  // A shared file is stored as a separate copy in its circle/commons space
  // (see main.rs share_file), not flagged on the original Vault record — so
  // "has this Vault file been shared, and where" is answered by matching its
  // content hash against what's actually sitting in each of those spaces.
  const [sharedCas, setSharedCas] = useState<Record<string, string[]>>({});
  const loadSharedMap = async () => {
    if (!window.__TAURI__) return;
    try {
      const circlesResult = await window.__TAURI__.core.invoke('list_my_circles').catch(() => null);
      const circles: any[] = Array.isArray(circlesResult) ? circlesResult : (circlesResult?.circles || []);
      const spaces: { space: string; label: string }[] = [
        { space: 'commons', label: 'Commons' },
        ...(await Promise.all(circles.map(async c => ({
          space: `circle:${c.circle_id}`,
          label: await resolveCircleName(c.circle_id),
        })))),
      ];
      const map: Record<string, string[]> = {};
      await Promise.all(spaces.map(async ({ space, label }) => {
        try {
          const data = await window.__TAURI__!.core.invoke('list_files', { space });
          for (const f of (data?.files || [])) {
            if (!f.content_cas) continue;
            (map[f.content_cas] ||= []).push(label);
          }
        } catch { /* space unreachable locally — skip */ }
      }));
      setSharedCas(map);
    } catch (e) {
      console.warn('Failed to build shared-files map:', e);
    }
  };

  // ─── Upload (base64 ingest — dropped/selected File objects) ────────────────
  const uploadFiles = async (fileList: File[]) => {
    if (fileList.length === 0) return;
    setIsUploading(true);
    let successCount = 0, errorCount = 0;
    for (let i = 0; i < fileList.length; i++) {
      const file = fileList[i];
      setUploadProgress({ current: i + 1, total: fileList.length, fileName: file.name });
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let base64 = '';
        const chunkSize = 8192;
        for (let j = 0; j < bytes.length; j += chunkSize) {
          base64 += String.fromCharCode(...Array.from(bytes.subarray(j, j + chunkSize)));
        }
        base64 = btoa(base64);
        if (window.__TAURI__) {
          const result = await window.__TAURI__.core.invoke('upload_file', {
            fileName: file.name, filePath: '/', space: VAULT_SPACE,
            mimeType: file.type || 'application/octet-stream', content: base64,
          });
          if (result.success) successCount++;
        } else {
          throw new Error('Tauri API not available');
        }
      } catch (e) {
        errorCount++;
        console.error('Upload error:', e);
      }
    }
    setIsUploading(false);
    setUploadProgress({ current: 0, total: 0, fileName: '' });
    addToast(
      errorCount > 0 ? `Uploaded ${successCount}/${fileList.length} — ${errorCount} failed` : `Uploaded ${successCount} file${successCount > 1 ? 's' : ''} successfully`,
      errorCount > 0 ? 'error' : 'success'
    );
    loadFiles();
  };

  // ─── Streaming upload by path (native dialog) ──────────────────────────────
  const uploadPaths = async (paths: string[]) => {
    if (paths.length === 0) return;
    setIsUploading(true);
    let successCount = 0, errorCount = 0;
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i];
      const name = basenameOf(p);
      setUploadProgress({ current: i + 1, total: paths.length, fileName: name });
      try {
        const result = await window.__TAURI__!.core.invoke('upload_file_from_path', {
          fileName: name, filePath: '/', space: VAULT_SPACE, mimeType: '', srcPath: p,
        });
        if (result.success) successCount++;
      } catch (err) {
        errorCount++;
        console.error('Upload error:', err);
      }
    }
    setIsUploading(false);
    setUploadProgress({ current: 0, total: 0, fileName: '' });
    addToast(
      errorCount > 0 ? `Uploaded ${successCount}/${paths.length} — ${errorCount} failed` : `Uploaded ${successCount} file${successCount > 1 ? 's' : ''}`,
      errorCount > 0 ? 'error' : 'success'
    );
    loadFiles();
  };

  const onBrowseClick = async () => {
    if (window.__TAURI__) {
      try {
        const selected = await window.__TAURI__.core.invoke('plugin:dialog|open', {
          options: { multiple: true, directory: false, title: 'Select files to upload' },
        });
        if (selected == null) return;
        const paths = Array.isArray(selected) ? selected : [selected];
        if (paths.length > 0) { await uploadPaths(paths); return; }
      } catch (e) {
        console.error('Native dialog unavailable, falling back to base64 input:', e);
      }
    }
    fileInputRef.current?.click();
  };

  const onFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      uploadFiles(Array.from(e.target.files));
      e.target.value = '';
    }
  };

  // ─── Delete ────────────────────────────────────────────────────────────────
  const deleteFile = async (id: string, name: string) => {
    try {
      if (window.__TAURI__) {
        await window.__TAURI__.core.invoke('delete_file', { fileId: id, space: VAULT_SPACE });
        addToast(`Deleted "${name}"`, 'success');
        loadFiles();
      }
    } catch (err) {
      addToast(`Failed to delete: ${(err as Error)?.message || String(err)}`, 'error');
    }
  };

  const deleteAllFiles = async () => {
    if (files.length === 0) return;
    const count = files.length;
    if (!window.confirm(`Delete all ${count} file${count > 1 ? 's' : ''} in your Vault? This cannot be undone.`)) return;
    let deleted = 0;
    try {
      if (window.__TAURI__) {
        for (const f of files) {
          try {
            await window.__TAURI__.core.invoke('delete_file', { fileId: f.id, space: VAULT_SPACE });
            deleted++;
          } catch (e) {
            console.error('Delete failed for', f.name, e);
          }
        }
      }
      addToast(`Deleted ${deleted}/${count} file${count > 1 ? 's' : ''}`, deleted === count ? 'success' : 'error');
      loadFiles();
    } catch (err) {
      addToast(`Failed to clear files: ${(err as Error)?.message || String(err)}`, 'error');
    }
  };

  // Bulk delete for the Vault select-mode bar — same batching shape as
  // deleteAllFiles (one confirm, one toast, one reload) but scoped to
  // whatever the user actually selected instead of everything.
  const deleteSelectedFiles = async (targets: FileRecord[]) => {
    if (targets.length === 0) return;
    if (!window.confirm(`Delete ${targets.length} file${targets.length > 1 ? 's' : ''}? This cannot be undone.`)) return;
    let deleted = 0;
    try {
      if (window.__TAURI__) {
        for (const f of targets) {
          try {
            await window.__TAURI__.core.invoke('delete_file', { fileId: f.id, space: VAULT_SPACE });
            deleted++;
          } catch (e) {
            console.error('Delete failed for', f.name, e);
          }
        }
      }
      addToast(`Deleted ${deleted}/${targets.length} file${targets.length > 1 ? 's' : ''}`, deleted === targets.length ? 'success' : 'error');
      loadFiles();
    } catch (err) {
      addToast(`Failed to delete selected files: ${(err as Error)?.message || String(err)}`, 'error');
    }
  };

  // ─── View ──────────────────────────────────────────────────────────────────
  const viewFile = async (f: FileRecord) => {
    if (!f.content_cas) { addToast('No local content for this file', 'info'); return; }
    try {
      const content = await window.__TAURI__!.core.invoke('get_file_content', { fileId: f.id, space: VAULT_SPACE });
      let bytes: Uint8Array;
      if (typeof content === 'string') {
        const binary = atob(content);
        bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      } else if (Array.isArray(content)) {
        bytes = new Uint8Array(content);
      } else if (content instanceof ArrayBuffer) {
        bytes = new Uint8Array(content);
      } else {
        throw new Error('Unexpected response type');
      }
      const mimeType = f.mime_type || 'application/octet-stream';
      const type = isImageFile(f.name, f.mime_type) ? 'image' : 'other';
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: mimeType });
      setFilePreview({ name: f.name, src: URL.createObjectURL(blob), type });
    } catch (e) {
      addToast(`File not available locally yet: ${e}`, 'info');
    }
  };

  // ─── Share ─────────────────────────────────────────────────────────────────
  const openShare = (files: FileRecord[]) => { setFilesForShare(files); setShareDialogOpen(true); };

  const handleShare = async (fileIds: string[], space: string, to: string[]) => {
    let ok = 0, fail = 0;
    for (const fileId of fileIds) {
      try {
        await window.__TAURI__?.core.invoke('share_file', { fileId, space, to });
        ok++;
      } catch (e) {
        fail++;
        console.error(`Failed to share ${fileId}:`, e);
      }
    }
    if (ok > 0) {
      addToast(
        fileIds.length === 1 ? '✅ File shared successfully!' : `✅ Shared ${ok}/${fileIds.length} files`,
        fail > 0 ? 'error' : 'success'
      );
      loadSharedMap();
      setTab('chat');
    } else {
      addToast('❌ Failed to share', 'error');
    }
  };

  // ─── Cross-space activity notifications ────────────────────────────────────
  // Whatever reaches the local inbox (file shares in Commons/Direct, but also
  // circle lifecycle activities like JoinRequest in a NAMED circle space) should
  // surface as a notification app-wide, not just while the Chat tab happens to
  // be mounted. Each activity routes to wherever it's actually actionable:
  // file shares → Chat/Inbox, JoinRequest → that circle's Pending tab.
  const [circleDeepLink, setCircleDeepLink] = useState<CircleDeepLink | null>(null);
  const inboxCursorsRef = useRef<Record<string, number>>({});

  // Shared by the in-app toast (below) and the OS notification body (in the
  // live-notification effect further down) — one description, not two
  // copies of the same branching that could quietly drift apart.
  const describeActivity = useCallback((a: any, spaceLabel: string): string => {
    const actorName = (a.actor || '').replace('did:web:', '').replace('did:przma:', '').replace(/\..+/, '') || 'Someone';
    const type = a.activity_type;
    if (type === 'JoinRequest') return `${actorName} requested to join "${spaceLabel}"`;
    if (type === 'Joined') return `${actorName} joined "${spaceLabel}"`;
    if (a.object_name) return `${actorName} shared "${a.object_name}" in ${spaceLabel}`;
    return `${actorName} — ${type} in ${spaceLabel}`;
  }, []);

  const routeActivity = useCallback((a: any, spaceLabel: string, circleId?: string) => {
    const type = a.activity_type;
    const text = describeActivity(a, spaceLabel);
    if (type === 'JoinRequest') {
      addToast(text, 'info', circleId
        ? () => { setTab('circles'); setCircleDeepLink({ circleId, tab: 'pending' }); }
        : undefined);
    } else if (type === 'Joined') {
      addToast(text, 'success');
    } else if (a.object_name) {
      setInboxUnread((prev) => prev + 1);
      addToast(`${text} — check your Inbox`, 'info', () => setTab('chat'));
    } else {
      addToast(text, 'info');
    }
  }, [addToast, describeActivity]);

  const pollAllInboxes = useCallback(async () => {
    if (!window.__TAURI__ || !isAuthenticated) return;
    try {
      const circlesResult = await window.__TAURI__.core.invoke('list_my_circles').catch(() => null);
      const circleList: any[] = Array.isArray(circlesResult) ? circlesResult : (circlesResult?.circles || []);
      const spaces: { space: string; label: string; circleId?: string }[] = [
        { space: 'commons', label: 'Commons' },
        { space: 'circle:default', label: 'Direct' },
        ...(await Promise.all(circleList.map(async c => ({
          space: `circle:${c.circle_id}`,
          label: await resolveCircleName(c.circle_id),
          circleId: c.circle_id as string,
        })))),
      ];

      for (const s of spaces) {
        const since = inboxCursorsRef.current[s.space] ?? 0;
        let activities: any[] = [];
        try {
          activities = since === 0
            ? await window.__TAURI__.core.invoke('get_timeline', { space: s.space })
            : await window.__TAURI__.core.invoke('get_timeline_since', { space: s.space, sinceMicros: since });
        } catch {
          continue; // space unreachable (e.g. not synced yet) — try again next cycle
        }
        if (!activities || activities.length === 0) continue;

        const maxCursor = activities.reduce((m, a) => Math.max(m, a.created_at), since);
        const firstLoad = since === 0;
        inboxCursorsRef.current[s.space] = maxCursor;

        // First-ever poll of a space just seeds the cursor from history —
        // otherwise every pre-existing activity would fire as a "new" toast
        // the moment the app starts.
        if (firstLoad) continue;

        for (const a of activities) routeActivity(a, s.label, s.circleId);
      }
    } catch (e) {
      console.warn('Inbox poll failed:', e);
    }
  }, [isAuthenticated, routeActivity, resolveCircleName]);

  useEffect(() => {
    if (!isAuthenticated) return;
    pollAllInboxes();
    const interval = setInterval(pollAllInboxes, 30000);
    return () => clearInterval(interval);
  }, [isAuthenticated, pollAllInboxes]);

  // ─── Live notifications (NotificationChannel) ──────────────────────────────
  // Instant counterpart to the 30s poll above. The poll keeps running
  // unconditionally as the fallback — if this socket never connects, drops,
  // or the backend's real-time layer is down, notifications still arrive
  // within 30s exactly as they always have. This effect only shaves that
  // latency to "instant" for whoever's actively connected right now.
  useEffect(() => {
    if (!isAuthenticated || !authToken || !authDid) return;
    let cancelled = false;
    let channel: Channel | null = null;

    (async () => {
      try {
        const socket = await getSocket(authToken);
        channel = joinNotificationChannel(
          socket,
          authDid,
          async (activity: any) => {
            if (cancelled) return;
            // Same de-dupe cursor pollAllInboxes uses — without advancing
            // it here, the next poll cycle would see this exact activity
            // again (it's now genuinely written to the inbox by the
            // backend's fan-out) and route it a second time.
            const space = activity.space || 'commons';
            const prevCursor = inboxCursorsRef.current[space] ?? 0;
            inboxCursorsRef.current[space] = Math.max(prevCursor, activity.created_at ?? 0);

            let label = space;
            let circleId: string | undefined;
            if (space === 'commons') label = 'Commons';
            else if (space === 'circle:default') label = 'Direct';
            else if (space.startsWith('circle:')) {
              const id: string = space.slice('circle:'.length);
              circleId = id;
              label = await resolveCircleName(id);
            }
            routeActivity(activity, label, circleId);

            // OS toast — only when the window ISN'T focused. If the user's
            // already looking at the window, the in-app toast above is
            // enough; a native popup on top of that would be redundant
            // noise. This is the piece that actually makes a notification
            // visible while the window is hidden in the tray (see
            // main.rs's CloseRequested handler) — without it, a
            // background notification arrives and updates state but
            // nothing appears on the desktop until the window is reopened.
            try {
              const focused = await getCurrentWindow().isFocused();
              if (!focused && (await isPermissionGranted())) {
                sendNotification({ title: 'PRZMA', body: describeActivity(activity, label) });
              }
            } catch (e) {
              console.warn('OS notification failed:', e);
            }
          },
          (reason) => console.warn('NotificationChannel join failed, relying on poll:', reason)
        );
      } catch (e) {
        console.warn('Live notification socket unavailable, relying on poll:', e);
      }
    })();

    // Leave only this channel — the socket itself is a shared singleton
    // Circles.tsx may also be using for open circle channels.
    return () => {
      cancelled = true;
      channel?.leave();
    };
  }, [isAuthenticated, authToken, authDid, routeActivity, resolveCircleName, describeActivity]);

  // OS notification permission — requested once, app-level (not tied to
  // login), so it's already granted by the time the first notification
  // needs to fire one. Windows typically grants this silently for desktop
  // apps rather than showing a prompt, but the check/request is still
  // required by the plugin before sendNotification is allowed to do anything.
  useEffect(() => {
    if (!window.__TAURI__) return;
    (async () => {
      try {
        if (!(await isPermissionGranted())) {
          await requestPermission();
        }
      } catch (e) {
        console.warn('Notification permission request failed:', e);
      }
    })();
  }, []);

  // ─── Self-update ────────────────────────────────────────────────────────────
  // Pull-based, not push: nothing reaches an installed copy until IT checks the
  // manifest endpoint (tauri.conf.json plugins.updater.endpoints). Checked once
  // on login and every hour after — a user who leaves the app open for days
  // still finds out without needing to restart to trigger a fresh check.
  // Restart is user-triggered (a second click), never automatic — applying an
  // update requires relaunching the process, which would otherwise interrupt
  // whatever they're doing (e.g. mid-message) with no warning.
  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    let updateToastShown = false;

    const runCheck = async () => {
      if (updateToastShown) return; // already have a pending prompt up — don't stack another
      try {
        const update = await checkForUpdate();
        if (cancelled || !update) return;
        updateToastShown = true;
        addToast(`Update available (v${update.version}) — click to install`, 'info', async () => {
          try {
            await update.downloadAndInstall();
            if (cancelled) return;
            addToast('Update installed — click to restart and finish', 'success', () => { relaunch(); });
          } catch (e) {
            updateToastShown = false;
            addToast(`Update failed: ${e}`, 'error');
          }
        });
      } catch (e) {
        console.warn('Update check failed:', e);
      }
    };

    runCheck();
    const interval = setInterval(runCheck, 60 * 60 * 1000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [isAuthenticated, addToast]);

  // ─── Auth handlers ─────────────────────────────────────────────────────────
  const handleAuthenticated = useCallback((result: AuthResult) => {
    setAuthToken(result.token);
    setAuthNickname(result.nickname);
    setAuthDid(result.did);
    localStorage.setItem('przma_api_token', result.token);
    localStorage.setItem('przma_api_nickname', result.nickname);
    localStorage.setItem('przma_api_did', result.did);
    if (result.did) setDid(result.did);
    addToast(`Signed in as ${result.nickname}`, 'success');
  }, [addToast]);

  // `reason` is set when this is an involuntary logout (e.g. the backend
  // rejected our session token — see session-expired listener below) rather
  // than the user clicking Sign Out, so the toast can say why.
  const handleLogout = useCallback((reason?: string) => {
    setAuthToken('');
    setAuthNickname('');
    setAuthDid('');
    localStorage.removeItem('przma_api_token');
    localStorage.removeItem('przma_api_nickname');
    localStorage.removeItem('przma_api_did');
    setOverlay(null);
    addToast(reason || 'Signed out', reason ? 'error' : 'info');
  }, [addToast]);

  // ─── Restore + verify a persisted session on startup ───────────────────────
  // A token pulled from localStorage was never actually checked — it just
  // means SOME login once succeeded, possibly against a server that's since
  // gone down or revoked it. Previously `isAuthenticated` was set from its
  // mere presence, so a stale/dead token still showed the full app as
  // "signed in" until the user tried to do something and everything failed
  // silently. This verifies it for real before rendering past the gate:
  // 1. Re-sync the token+DID into Rust (must happen first — auth_get_account
  //    reads Rust's AUTH_TOKEN global, not anything passed from here).
  // 2. Call auth_get_account (hits the backend's verify_credentials) to
  //    confirm the token is still valid AND the server is reachable.
  // 3. On failure, sign out for real (clears the stale localStorage state)
  //    instead of leaving a UI that claims to be connected when it isn't.
  useEffect(() => {
    if (!window.__TAURI__ || !authToken || !authDid) {
      setSessionVerifying(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        await window.__TAURI__!.core.invoke('set_auth_token', { token: authToken, did: authDid });
        await window.__TAURI__!.core.invoke('auth_get_account');
        if (!cancelled) setSessionVerifying(false);
      } catch (e) {
        if (cancelled) return;
        handleLogout(`Session could not be verified (${e}) — please sign in again`);
        setSessionVerifying(false);
      }
    })();
    return () => { cancelled = true; };
    // Intentionally only re-runs when the token/DID actually change (e.g. a
    // fresh login) — not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authToken, authDid]);

  // ─── Session expiry ──────────────────────────────────────────────────────
  // Rust clears AUTH_TOKEN and emits this the moment a REAL session token
  // (not the demo fallback) gets a 401 from the backend — previously that
  // just retried forever in the background log with nothing shown here.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    const setup = async () => {
      if (!window.__TAURI__) return;
      try {
        unlisten = await window.__TAURI__.event.listen('session-expired', () => {
          handleLogout('Session expired — please sign in again');
        });
      } catch (e) {
        console.warn('Tauri event listener failed:', e);
      }
    };
    setup();
    return () => { unlisten?.(); };
  }, [handleLogout]);

  // ─── Navigation ────────────────────────────────────────────────────────────
  const selectTab = (t: OliTab) => {
    setOverlay(null);
    if (t === 'chat') setInboxUnread(0);
    setTab(t);
  };

  const onBack = () => {
    if (overlay) { setOverlay(null); return; }
    setTab('oli');
  };

  const onDrawerAction = (action: DrawerAction) => {
    switch (action) {
      case 'profile': setOverlay('account'); break;
      case 'settings': setOverlay('settings'); break;
      case 'notifications': setInboxUnread(0); setTab('chat'); break;
      default: addToast('Coming soon', 'info');
    }
  };

  const onCreateAction = (key: string) => {
    if (key === 'upload') { setTab('vault'); setTimeout(onBrowseClick, 60); }
    else if (key === 'circle') setTab('circles');
    else if (key === 'commons') setTab('commons');
    else if (key === 'chat') setTab('chat');
  };

  // ═══════════════════════════════════════════════════════════════════════════
  // RENDER — Auth gate
  // ═══════════════════════════════════════════════════════════════════════════
  // A restored token that hasn't been verified yet — show a lightweight
  // loading state rather than flashing the full authenticated app for a
  // session that might turn out to be dead the instant it's checked.
  if (isAuthenticated && sessionVerifying) {
    return (
      <div className={`app theme-${theme}`}>
        <div className="auth-overlay">
          <div className="auth-verifying">
            <span className="spinner" />
            <p>Verifying session…</p>
          </div>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className={`app theme-${theme}`}>
        <div className="auth-overlay">
          <Auth onAuthenticated={handleAuthenticated} />
        </div>
      </div>
    );
  }

  const renderContent = () => {
    if (overlay === 'account') {
      return (
        <div className="oli-content-inner">
          <Account nickname={authNickname} did={authDid || did} onLogout={handleLogout} />
        </div>
      );
    }
    if (overlay === 'settings') {
      return (
        <div className="oli-content-inner">
          <div className="oli-screen-head">
            <h1>Settings</h1>
            <p>Identity · Appearance · Preferences</p>
          </div>
          <div className="settings-section" style={{ padding: '16px 15px' }}>
            <div className="form-group">
              <label className="form-label">Appearance</label>
              <button className="ghost-btn" onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}>
                {theme === 'dark' ? '☀️ Switch to Light' : '🌙 Switch to Dark'}
              </button>
            </div>
            <div className="form-group">
              <label className="form-label">Identity (DID)</label>
              <code style={{ fontSize: 12, wordBreak: 'break-all' }}>{authDid || did || '—'}</code>
            </div>
          </div>
        </div>
      );
    }

    switch (tab) {
      case 'oli':
        return <HomeScreen isOnline={isOnline} />;
      case 'vault':
        return (
          <VaultScreen
            files={files}
            sharedCas={sharedCas}
            isUploading={isUploading}
            uploadProgress={uploadProgress}
            onBrowse={onBrowseClick}
            onDropFiles={uploadFiles}
            onRefresh={() => { loadFiles(); loadSharedMap(); }}
            onDeleteAll={deleteAllFiles}
            onView={viewFile}
            onShare={(f) => openShare([f])}
            onDelete={deleteFile}
            onDeleteMany={deleteSelectedFiles}
            onShareMany={openShare}
          />
        );
      case 'circles':
        return (
          <div className="oli-content-inner" style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, padding: '12px 15px' }}>
            <Circles
              userDid={authDid || did}
              authToken={authToken}
              deepLink={circleDeepLink}
              onDeepLinkHandled={() => setCircleDeepLink(null)}
            />
          </div>
        );
      case 'commons':
        return <CommonsScreen />;
      case 'notes':
        return <Placeholder icon="book-open" title="Notes" subtitle="Your sovereign notes — coming soon" />;
      case 'time':
        return <Placeholder icon="clock" title="Time" subtitle="Rituals, reminders & scheduling — coming soon" />;
      case 'chat':
        return <ChatScreen userDid={authDid || did} />;
      case 'create':
        return <CreateScreen onAction={onCreateAction} />;
      default:
        return null;
    }
  };

  return (
    <div className="oli-app" data-theme={theme}>
      <AppHeader
        isDark={theme === 'dark'}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onOpenDrawer={() => setDrawerOpen(true)}
        onBack={onBack}
      />

      <div className="oli-body">
        <SideNav active={tab} onSelect={selectTab} chatBadge={inboxUnread} />
        <main className="oli-content">{renderContent()}</main>
      </div>

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        onAction={onDrawerAction}
        onLogout={handleLogout}
        nickname={authNickname}
        email={authDid || did}
      />

      {/* Hidden file input fallback */}
      <input ref={fileInputRef} type="file" multiple className="hidden" onChange={onFileInputChange} />

      {/* File preview modal */}
      {filePreview && (
        <div className="preview-overlay" onClick={() => setFilePreview(null)}>
          <div className="preview-modal" onClick={(e) => e.stopPropagation()}>
            <div className="preview-header">
              <span className="preview-title" title={filePreview.name}>{filePreview.name}</span>
              <button className="close-btn" onClick={() => setFilePreview(null)}>✕</button>
            </div>
            <div className="preview-body">
              {filePreview.type === 'image' ? (
                <img src={filePreview.src} alt={filePreview.name} className="preview-img" />
              ) : (
                <div className="preview-unsupported">
                  <span style={{ fontSize: '56px' }}>{getFileIcon(filePreview.name)}</span>
                  <p>Preview not available for this file type</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Share dialog */}
      <ShareDialog
        isOpen={shareDialogOpen}
        files={filesForShare}
        onClose={() => { setShareDialogOpen(false); setFilesForShare([]); }}
        onShare={handleShare}
      />

      {/* Toasts */}
      <div className="toast-container">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`toast ${t.type} ${t.exiting ? 'exiting' : ''}${t.onClick ? ' clickable' : ''}`}
            onClick={t.onClick ? () => { t.onClick!(); dismissToast(t.id); } : undefined}
          >
            <span className="toast-icon">{t.type === 'success' ? '✅' : t.type === 'error' ? '❌' : 'ℹ️'}</span>
            <span className="toast-msg">{t.text}</span>
            <button className="toast-close" onClick={(e) => { e.stopPropagation(); dismissToast(t.id); }}>×</button>
          </div>
        ))}
      </div>
    </div>
  );
}
