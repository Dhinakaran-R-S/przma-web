/**
 * secure-url.ts
 * ──────────────
 * One place that decides whether a network target is acceptable.
 *
 * Rule: traffic that crosses a network must be encrypted, so https:// and
 * wss:// are always fine. Plain http:// and ws:// are accepted ONLY when the
 * host is this machine itself (localhost / 127.0.0.1 / ::1) — that traffic
 * never leaves the box, so there is nothing to eavesdrop on. A raw public IP
 * or any other hostname over plain http/ws is refused.
 */

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

/** True for https/wss anywhere, or http/ws to a loopback host only. */
export function isSecureTarget(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === 'https:' || parsed.protocol === 'wss:') return true;
  if (parsed.protocol === 'http:' || parsed.protocol === 'ws:') return isLoopbackHost(parsed.hostname);
  return false;
}

/**
 * Returns `value` (without a trailing slash) if it is set and secure,
 * otherwise throws a message naming the setting — so a misconfiguration
 * fails loudly instead of silently sending data in clear text.
 */
export function requireSecureTarget(value: string | undefined, name: string): string {
  if (!value) throw new Error(`${name} is not set`);
  if (!isSecureTarget(value)) {
    throw new Error(`${name}="${value}" is not allowed: use https:// (plain http is only allowed for localhost)`);
  }
  return value.replace(/\/+$/, '');
}

/**
 * Builds the WebSocket URL for `path` on the page's own origin:
 * https page → wss://, http page → ws:// (and only if that page is on
 * localhost, e.g. `next dev`). Never produces ws:// for a real host.
 */
export function toSocketUrl(
  path: string,
  loc: Pick<Location, 'protocol' | 'host' | 'hostname'> = window.location
): string {
  const p = path.startsWith('/') ? path : `/${path}`;
  if (loc.protocol === 'https:') return `wss://${loc.host}${p}`;
  if (loc.protocol === 'http:' && isLoopbackHost(loc.hostname)) return `ws://${loc.host}${p}`;
  throw new Error(`refusing to open an unencrypted WebSocket from ${loc.protocol}//${loc.host}`);
}
