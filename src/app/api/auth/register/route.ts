import { NextRequest, NextResponse } from 'next/server';
import { checkNewAccount } from '@/lib/account-rules';
import {
  AuthError, clientAddress, createAccount, failed, jsonBody, limit, ownOrigin, passwordGrant, requireOwnPage, signedIn, text,
} from '@/lib/server/keycloak-server';

/** Slower than a person needs to fill the form in, so scripted sign-ups are turned away. */
const MIN_FILL_MS = 1500;

export async function POST(req: NextRequest) {
  try {
    requireOwnPage(req);
    const body = await jsonBody(req);
    // A hidden field no person sees, and a form filled in faster than a person can: both are robots.
    if (text(body.website, 100) || typeof body.fillMs !== 'number' || body.fillMs < MIN_FILL_MS) {
      throw new AuthError(400, 'Please check the details and try again.');
    }
    const account = {
      username: text(body.username, 64).trim().toLowerCase(),
      email: text(body.email, 254).trim().toLowerCase(),
      firstName: text(body.firstName, 64).trim(),
      lastName: text(body.lastName, 64).trim(),
      password: text(body.password, 256),
    };
    const problem = checkNewAccount(account);
    if (problem) throw new AuthError(400, problem);
    limit(`register:${clientAddress(req)}`, 5, 10 * 60_000);
    limit('register-all', 60, 10 * 60_000);

    const { needsConfirmation } = await createAccount(account, ownOrigin(req));
    if (needsConfirmation) {
      return NextResponse.json(
        { message: `Your account was created. We sent a link to ${account.email}: open it to confirm your email, then sign in.` },
        { status: 202 }
      );
    }
    try {
      return signedIn(await passwordGrant(account.username, account.password));
    } catch (err) {
      // The account exists; signing in needs something more.
      return NextResponse.json({ message: `Your account was created. ${err instanceof Error ? err.message : ''}` }, { status: 202 });
    }
  } catch (err) {
    return failed(err);
  }
}
