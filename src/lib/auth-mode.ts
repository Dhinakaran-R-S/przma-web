/**
 * Where people sign in.
 *   "app"      – our own sign-in and registration forms; Keycloak stores and
 *                checks the accounts but its pages are never shown.
 *   otherwise  – Keycloak's hosted login page (redirect).
 *
 * NEXT_PUBLIC_AUTH_MODE is fixed at build time. scripts/remote-deploy.sh picks
 * "app" only when Keycloak accepts password sign-in for the client, so a deploy
 * cannot lock everyone out.
 */
export const appSignIn = (): boolean => process.env.NEXT_PUBLIC_AUTH_MODE === 'app';
