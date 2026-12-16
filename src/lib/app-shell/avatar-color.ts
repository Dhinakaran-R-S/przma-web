/** Each person gets their own color, always the same one, so people are easy to tell apart at a glance. */
const PALETTE: [string, string][] = [
  ['#4c9be8', '#2563c9'],
  ['#a07be6', '#6d3fd1'],
  ['#6cc13c', '#3a8a1f'],
  ['#f1b92b', '#c98a05'],
  ['#f08a4b', '#d4571b'],
  ['#3cc2b5', '#178f86'],
  ['#e8618c', '#c2306a'],
  ['#7d8cf0', '#4a56c9'],
];

export function avatarColor(name: string | null | undefined): string {
  const text = (name ?? '').toLowerCase();
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  const [a, b] = PALETTE[h % PALETTE.length];
  return `linear-gradient(140deg, ${a}, ${b})`;
}
