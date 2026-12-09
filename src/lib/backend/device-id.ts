/**
 * This browser's name towards the chat service: messages wait for each device
 * until it confirms them. Not a secret, and one per browser profile.
 */
const KEY = 'przma-chat-device';
let memory: string | null = null;

const random = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

export function deviceId(): string {
  try {
    const saved = window.localStorage.getItem(KEY);
    if (saved) return saved;
    const made = `web-${random()}`;
    window.localStorage.setItem(KEY, made);
    return made;
  } catch {
    // Storage blocked: the same id for as long as the page lives.
    return (memory ??= `web-${random()}`);
  }
}

/** E.g. "Edge on Windows". */
export function deviceName(agent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): string {
  const browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : 'Browser';
  const system = /Android/.test(agent) ? 'Android' : /iPhone|iPad/.test(agent) ? 'iOS' : /Windows/.test(agent) ? 'Windows' : /Mac OS/.test(agent) ? 'macOS' : /Linux/.test(agent) ? 'Linux' : '';
  return system ? `${browser} on ${system}` : browser;
}
