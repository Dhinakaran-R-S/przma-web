/**
 * What a new account must look like. Used by the form and again by the server.
 * The username becomes part of the person's identity (did:przma:<username>),
 * so it is limited to characters that are safe there.
 */
export const MIN_PASSWORD = 10;

export function checkNewAccount(a: { username: string; email: string; firstName: string; lastName: string; password: string }): string | null {
  if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(a.username)) {
    return 'Username: 3 to 32 characters, small letters, numbers, dot, dash or underscore.';
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email)) return 'Enter a valid email address.';
  if (!a.firstName || !a.lastName) return 'Enter your first and last name.';
  if (a.password.length < MIN_PASSWORD) return `Password: at least ${MIN_PASSWORD} characters.`;
  if (a.password.toLowerCase().includes(a.username)) return 'The password must not contain your username.';
  return null;
}
