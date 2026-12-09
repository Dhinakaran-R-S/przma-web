import { Socket, Channel, Presence } from 'phoenix';

/**
 * Singleton Phoenix socket — shared by the Chat tab's circle channel and
 * NotificationChannel (live in-app notifications).
 *
 * Backend: PRZMAWeb.Endpoint mounts `socket "/socket", PRZMAWeb.UserSocket,
 * websocket: true` on its OWN listener, port 4001 — deliberately separate
 * from the REST API's port 4000 (bare Plug.Cowboy + Router), so the
 * real-time layer is purely additive and can never affect REST. See
 * config/config.exs `config :przma, PRZMAWeb.Endpoint, http: [port: 4001]`.
 *
 * UserSocket.connect/3 checks the `token` connect param the exact same way
 * PRZMAWeb.Plugs.DIDAuth checks every REST call's Authorization header — a
 * non-empty token, `demo-` prefix stripped, remainder = the DID. Same
 * authToken this app already sends on REST calls, no separate credential.
 * This is demo/dev-grade auth (documented as such server-side); tighten
 * both together when real credential verification lands.
 *
 * Two channels ride this one socket:
 *   circle:<id>          — CircleChannel, joined per open circle (Circles.tsx)
 *   notifications:<did>  — NotificationChannel, joined once per session
 *
 * Receive-only: both are a live push layer, not a request/response
 * transport. Sending a message, joining, approving, listing members, etc.
 * are all still plain REST calls regardless of whether this socket is
 * connected — nothing here makes those faster, it only removes the poll
 * delay for whoever's actively connected.
 */

let socket: Socket | null = null;
let socketToken: string | null = null;

async function backendWsUrl(): Promise<string> {
  // @ts-ignore
  const httpUrl: string = await window.__TAURI__?.core.invoke('get_backend_url');
  // REST and the WebSocket endpoint are on different ports (4000 vs 4001) —
  // swap the port, not just the protocol. Strip any trailing slash BEFORE
  // the port regex, or a URL like "http://localhost:4000/" won't match
  // (it ends in "/", not a digit). Hardcoded :4001 is a dev-stage
  // assumption (matches config.exs today) — a production deployment behind
  // a reverse proxy would need this to come from config, not be assumed.
  const base = httpUrl.replace(/\/$/, '');
  const withWsPort = /:\d+$/.test(base) ? base.replace(/:\d+$/, ':4001') : `${base}:4001`;
  const wsUrl = withWsPort.replace(/^http/, 'ws');
  return `${wsUrl}/socket`;
}

/** Get (or lazily create) the shared socket, reconnecting if the auth token changed. */
export async function getSocket(token: string): Promise<Socket> {
  if (socket && socketToken === token) return socket;

  if (socket) {
    socket.disconnect();
    socket = null;
  }

  const endpoint = await backendWsUrl();
  socket = new Socket(endpoint, { params: { token } });
  socketToken = token;
  socket.connect();
  return socket;
}

export function disconnectSocket() {
  socket?.disconnect();
  socket = null;
  socketToken = null;
}

/**
 * Joins `circle:<circleId>`. The backend rejects this (CircleChannel.join/3)
 * for anyone who doesn't currently resolve an active role in the circle —
 * e.g. a removed or muted-to-inactive member — responding
 * `{:error, %{reason: "forbidden"}}`. `onError` surfaces that instead of
 * letting the channel fail silently (no crash, just an inert channel with
 * no explanation, which is worse than an explicit fallback-to-polling notice).
 */
export function joinCircleChannel(
  sock: Socket,
  circleId: string,
  onError?: (reason: string) => void
): Channel {
  const channel = sock.channel(`circle:${circleId}`, {});
  channel.join()
    .receive('error', (resp: { reason?: string }) => {
      onError?.(resp?.reason || 'join rejected');
    })
    .receive('timeout', () => {
      onError?.('timeout');
    });
  return channel;
}

/**
 * Joins `notifications:<did>` — live counterpart to App.tsx's pollAllInboxes
 * (which polls GET /inbox/:space every 30s and stays running regardless,
 * as the fallback for when this channel is down or never connects).
 * NotificationChannel.join/3 only checks that `did` matches the socket's
 * own authenticated DID (no membership check needed, unlike circles) —
 * one join per session covers every space/circle for this DID.
 */
export function joinNotificationChannel(
  sock: Socket,
  did: string,
  onNotification: (activity: Record<string, unknown>) => void,
  onError?: (reason: string) => void
): Channel {
  const channel = sock.channel(`notifications:${did}`, {});
  channel.on('notification:new', onNotification);
  channel.join()
    .receive('error', (resp: { reason?: string }) => {
      onError?.(resp?.reason || 'join rejected');
    })
    .receive('timeout', () => {
      onError?.('timeout');
    });
  return channel;
}

export { Presence };
export type { Channel };
