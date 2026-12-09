/**
 * profile-api.ts
 * ────────────────
 * Real client for przma_backend's Profile GraphQL API — confirmed against
 * the actual schema.ex, profile_resolver.ex, profile_types.ex, and
 * router.ex source (all read directly from the backend repo, not
 * guessed): query `profile`, mutations `create_profile`/`update_profile`,
 * gated by the same :require_did_auth (KeycloakAuth) → :graphql_context
 * pipeline as everything else, reading did/tenant_uuid off the verified
 * JWT via conn.assigns.
 *
 * SWITCHED FROM REST — przma_backend exposes profile through BOTH a REST
 * controller (POST/GET/PATCH /api/v1/profile) and this GraphQL schema at
 * the same time; both hit the identical underlying Profile module. The
 * frontend now uses GraphQL exclusively for profile, so there's one API
 * shape for this data instead of two parallel paths to the same thing.
 *
 * NOT-FOUND PARITY: the REST controller maps ANY {:error, reason} from
 * Profile.get/2 to a blanket 404 (confirmed by reading profile_controller.ex
 * — it never distinguished "not found" from a real failure either). The
 * GraphQL resolver does the same underlying call, just surfaced as a
 * GraphQL `errors` array instead of an HTTP status. So fetchProfile below
 * treats ANY error on the `profile` query as "no profile yet" (returns
 * null) — the same behavior the REST version had, not a new distinction.
 */

import { graphqlUrl } from "./pzdb/endpoints";
import { isNotRegistered, registerWithBackend } from "./backend/ensure-registered";
import { reportIfSessionEnded } from './backend/session-end';
import type { AuthSession } from "./auth";

export interface ProfileAttrs {
  display_name?: string;
  bio?: string;
  avatar_cid?: string;
  nickname?: string;
  [key: string]: unknown;
}

export interface Profile extends ProfileAttrs {
  did?: string;
  tenant_uuid?: string;
  [key: string]: unknown;
}

interface GraphQLResponse<T> {
  data?: T;
  errors?: { message: string }[];
}

async function graphqlRequest<T>(
  session: AuthSession,
  query: string,
  variables: Record<string, unknown>
): Promise<GraphQLResponse<T>> {
  const send = async (): Promise<GraphQLResponse<T>> => {
    const res = await fetch(graphqlUrl(), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) {
      throw new Error(`profile GraphQL request: HTTP ${res.status}`);
    }
    return (await res.json()) as GraphQLResponse<T>;
  };

  // This client returns errors instead of throwing them, so the "not registered yet" refusal is
  // looked for in the answer: a brand-new account is registered and the request is tried once more.
  let answer = await send();
  if (isNotRegistered(answer.errors)) {
    await registerWithBackend(session.token);
    answer = await send();
  }
  reportIfSessionEnded(answer.errors);
  return answer;
}

// The backend's Absinthe schema uses the default naming convention, so its
// snake_case Elixir names are exposed to GraphQL as camelCase:
// display_name -> displayName, avatar_cid -> avatarCid, create_profile ->
// createProfile. Sending the snake_case names is rejected as "unknown field".
// The functions in this file keep the snake_case shape callers already use
// and translate on the wire.
const PROFILE_FIELDS = "did email nickname displayName bio avatarCid createdAt updatedAt";

const PROFILE_QUERY = `
  query {
    profile { ${PROFILE_FIELDS} }
  }
`;

const CREATE_PROFILE_MUTATION = `
  mutation CreateProfile($nickname: String, $displayName: String, $bio: String, $avatarCid: String) {
    createProfile(nickname: $nickname, displayName: $displayName, bio: $bio, avatarCid: $avatarCid) { did }
  }
`;

const UPDATE_PROFILE_MUTATION = `
  mutation UpdateProfile($nickname: String, $displayName: String, $bio: String, $avatarCid: String) {
    updateProfile(nickname: $nickname, displayName: $displayName, bio: $bio, avatarCid: $avatarCid) { did }
  }
`;

/** Only the four fields the backend accepts, under their GraphQL names.
 *  Fields left undefined are omitted, so an update changes only what was sent. */
function toVariables(attrs: ProfileAttrs): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (attrs.nickname !== undefined) out.nickname = attrs.nickname;
  if (attrs.display_name !== undefined) out.displayName = attrs.display_name;
  if (attrs.bio !== undefined) out.bio = attrs.bio;
  if (attrs.avatar_cid !== undefined) out.avatarCid = attrs.avatar_cid;
  return out;
}

interface WireProfile {
  did?: string | null;
  email?: string | null;
  nickname?: string | null;
  displayName?: string | null;
  bio?: string | null;
  avatarCid?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

function fromWire(p: WireProfile): Profile {
  return {
    did: p.did ?? undefined,
    email: p.email ?? undefined,
    nickname: p.nickname ?? undefined,
    display_name: p.displayName ?? undefined,
    bio: p.bio ?? undefined,
    avatar_cid: p.avatarCid ?? undefined,
    created_at: p.createdAt ?? undefined,
    updated_at: p.updatedAt ?? undefined,
  };
}

/** GraphQL `profile` query — mirrors ProfileResolver.show/2 exactly: any
 *  GraphQL error (including "no profile created yet") comes back as an
 *  `errors` array rather than a clean null, so — same as the REST 404 this
 *  replaces — ANY error here is treated as "no profile yet," not thrown. */
export async function fetchProfile(session: AuthSession): Promise<Profile | null> {
  const { data, errors } = await graphqlRequest<{ profile: WireProfile | null }>(
    session,
    PROFILE_QUERY,
    {}
  );
  if (errors?.length || !data?.profile) return null;
  return fromWire(data.profile);
}

/** GraphQL `createProfile` mutation — mirrors ProfileResolver.create/2. */
export async function createProfile(session: AuthSession, attrs: ProfileAttrs): Promise<void> {
  const { errors } = await graphqlRequest(session, CREATE_PROFILE_MUTATION, toVariables(attrs));
  if (errors?.length) {
    throw new Error(`createProfile: ${errors[0].message}`);
  }
}

/** GraphQL `updateProfile` mutation — mirrors ProfileResolver.update/2. */
export async function updateProfile(session: AuthSession, attrs: ProfileAttrs): Promise<void> {
  const { errors } = await graphqlRequest(session, UPDATE_PROFILE_MUTATION, toVariables(attrs));
  if (errors?.length) {
    throw new Error(`updateProfile: ${errors[0].message}`);
  }
}

/** Create-if-missing, update-if-present — the shape an Account screen
 *  actually wants: one save action regardless of whether this is the
 *  user's first profile or their hundredth edit. */
export async function saveProfile(session: AuthSession, attrs: ProfileAttrs): Promise<void> {
  const existing = await fetchProfile(session);
  if (existing) {
    await updateProfile(session, attrs);
  } else {
    await createProfile(session, attrs);
  }
}
