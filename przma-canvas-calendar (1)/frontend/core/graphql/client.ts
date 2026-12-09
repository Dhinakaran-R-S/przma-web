// Framework-agnostic GraphQL client setup, built on @urql/core rather
// than a framework-specific urql package. This is deliberate: @urql/core
// has no React/React Native/DOM dependency, so this exact file is meant
// to be importable from both the web app (frontend/web/) and a future
// React Native app without change — only the framework bindings differ
// (the `urql` package's <Provider>/useQuery/useMutation/useSubscription
// for React and React Native both wrap this same client).
//
// Verify the exact @urql/core + graphql-ws APIs against whatever
// versions you install — this is illustrative, not copied from a
// specific version's docs. graphql-ws's WebSocket client is documented
// as working in React Native (it just needs a global WebSocket, which
// RN provides), but confirm that still holds for the version you pin.
import { createClient, subscriptionExchange, cacheExchange, fetchExchange } from '@urql/core';
import { createClient as createWSClient } from 'graphql-ws';

export interface PrzmaGraphqlConfig {
  httpUrl: string;
  wsUrl: string;
  /** Called per-request to attach auth — e.g. `() => ({ Authorization: 'Bearer ' + token })'. */
  getAuthHeaders?: () => Record<string, string>;
}

export function createPrzmaGraphqlClient(config: PrzmaGraphqlConfig) {
  const wsClient = createWSClient({
    url: config.wsUrl,
    connectionParams: () => config.getAuthHeaders?.() ?? {},
  });

  return createClient({
    url: config.httpUrl,
    fetchOptions: () => ({
      headers: config.getAuthHeaders?.() ?? {},
    }),
    exchanges: [
      cacheExchange,
      fetchExchange,
      subscriptionExchange({
        forwardSubscription: (request) => ({
          subscribe: (sink) => ({
            unsubscribe: wsClient.subscribe(request, sink),
          }),
        }),
      }),
    ],
  });
}
