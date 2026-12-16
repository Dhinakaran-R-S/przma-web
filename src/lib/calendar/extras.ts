/**
 * Things kept inside fields the backend already has:
 *   a video call link   a "Video call: <url>" line of the schedule's details
 *   a Vault file        a "📎 name: <url>" line of the shared notes (the url is a share link)
 *   a ticked-off task   the category "task:done"
 */
const VIDEO = /^Video call: (\S+)\s*$/im;

export function splitVideo(details: string): { details: string; video: string } {
  const m = details.match(VIDEO);
  return m ? { details: details.replace(m[0], '').replace(/\n{2,}/g, '\n').trim(), video: m[1] } : { details, video: '' };
}

export function joinVideo(details: string, video: string): string {
  const url = video.trim();
  if (!url) return details.trim();
  const full = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  return [details.trim(), `Video call: ${full}`].filter(Boolean).join('\n');
}

/** Web addresses written anywhere in these texts (only http and https become links). */
export function linksIn(...texts: (string | null | undefined)[]): string[] {
  const all = texts.join('\n').match(/https?:\/\/[^\s<>"')]+/gi) ?? [];
  return [...new Set(all)];
}

export const isVideoLink = (url: string): boolean => /meet\.google|zoom\.|teams\.(microsoft|live)|meet\.jit\.si|webex|whereby/i.test(url);

export const mapUrl = (place: string): string => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`;

export const fileLine = (name: string, url: string): string => `📎 ${name.replace(/[\r\n]+/g, ' ')}: ${url}`;

export const TASK_DONE = 'task:done';
