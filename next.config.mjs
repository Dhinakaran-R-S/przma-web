import { PHASE_PRODUCTION_BUILD, PHASE_PRODUCTION_SERVER } from 'next/constants.js'
import { fileURLToPath } from 'node:url'

// ---------------------------------------------------------------------------
// Transport-security guard (runs on `next build` only)
//
// NEXT_PUBLIC_* values and the rewrites below are BAKED INTO the build, so a
// wrong value cannot be fixed on the server afterwards. Twice already a build
// shipped with laptop values (raw IP / localhost ports, http Keycloak URL).
// This fails the build instead of shipping them.
//
// Rules:
//  - Anything the BROWSER talks to directly (Keycloak, an explicit GraphQL
//    backend) must be https:// (or wss:// for sockets), or a same-origin path.
//  - Rewrite targets are server-to-server hops. Plain http is accepted ONLY
//    for loopback (localhost / 127.0.0.1) — the traffic never leaves the
//    machine. A public IP or hostname over http is rejected.
//  - Escape hatch for a deliberate local build: PRZMA_ALLOW_INSECURE_BUILD=1
// ---------------------------------------------------------------------------
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/i

function hostOf(value) {
  try {
    return new URL(value).hostname
  } catch {
    return null
  }
}

function isSecureOrRelative(value) {
  return value.startsWith('/') || /^(https|wss):\/\//i.test(value)
}

function isSecureOrLoopback(value) {
  if (/^(https|wss):\/\//i.test(value)) return true
  if (/^(http|ws):\/\//i.test(value)) return LOOPBACK.test(hostOf(value) ?? '')
  return false
}

function assertSecureProductionEnv() {
  if (process.env.PRZMA_ALLOW_INSECURE_BUILD === '1') {
    console.warn('[security] PRZMA_ALLOW_INSECURE_BUILD=1 — transport checks skipped')
    return
  }

  const problems = []
  const env = process.env

  // Browser-facing: must be https / wss / same-origin path.
  const browserFacing = ['NEXT_PUBLIC_KEYCLOAK_URL', 'NEXT_PUBLIC_GRAPHQL_CALENDAR_BACKEND']
  if (!env.NEXT_PUBLIC_KEYCLOAK_URL) {
    problems.push('NEXT_PUBLIC_KEYCLOAK_URL is not set (login cannot work without it)')
  }
  for (const name of browserFacing) {
    const v = env[name]
    if (v && !isSecureOrRelative(v)) {
      problems.push(`${name}="${v}" is browser-facing and must start with https:// (or be a "/path")`)
    }
  }

  // Rewrite targets: must be set explicitly (the fallbacks below are raw
  // public IPs) and must be https, or http to loopback only.
  for (const name of ['NEXT_PUBLIC_API_URL', 'NEXT_PUBLIC_PRZMA_API_URL']) {
    const v = env[name]
    if (!v) {
      problems.push(`${name} is not set — the built-in fallback is a raw public IP over http`)
    } else if (!isSecureOrLoopback(v)) {
      problems.push(`${name}="${v}" must be https://, or http:// to localhost/127.0.0.1 only`)
    }
  }

  // Catch-all: any other NEXT_PUBLIC_* that holds a plain-http/ws URL to a
  // non-loopback host (e.g. a stale laptop or server IP).
  for (const [name, v] of Object.entries(env)) {
    if (!name.startsWith('NEXT_PUBLIC_') || !v) continue
    if (/^(http|ws):\/\//i.test(v) && !LOOPBACK.test(hostOf(v) ?? '')) {
      if (!problems.some((p) => p.startsWith(name))) {
        problems.push(`${name}="${v}" is a plain http/ws URL to a non-loopback host`)
      }
    }
  }

  if (problems.length > 0) {
    throw new Error(
      '\n[security] Refusing to build: insecure or missing transport configuration:\n' +
        problems.map((p) => `  - ${p}`).join('\n') +
        '\nFix the production env (e.g. .env.production.local) and rebuild.\n'
    )
  }
}

// ---------------------------------------------------------------------------
// Security headers (production only — dev needs eval/HMR sockets)
// ---------------------------------------------------------------------------
function securityHeaders() {
  const keycloakOrigin = (() => {
    try {
      return new URL(process.env.NEXT_PUBLIC_KEYCLOAK_URL ?? '').origin
    } catch {
      return ''
    }
  })()

  const csp = [
    "default-src 'self'",
    // Next.js emits inline bootstrap scripts without a nonce, so 'unsafe-inline'
    // is required; 'wasm-unsafe-eval' lets our WebAssembly (BLAKE3) compile
    // without allowing JS eval().
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
    // vault.css @imports the Inter font CSS from Google Fonts; allow exactly
    // those two hosts (stylesheet + font files), nothing broader.
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data: https://fonts.gstatic.com",
    "media-src 'self' blob:",
    // 'self' = this origin over https/wss. Keycloak is the only other origin
    // the browser calls directly. No http:/ws: allowed.
    // 'self' also covers this site's own wss:// (live updates go through the same origin), so
    // websockets to any other host are no longer allowed.
    `connect-src 'self' ${keycloakOrigin}`.replace(/\s+/g, ' ').trim(),
    // hash-worker.ts uses a module Worker; keycloak-js uses a status iframe.
    "worker-src 'self' blob:",
    `frame-src 'self' ${keycloakOrigin}`.trim(),
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    // Upgrade any stray http:// sub-request to https:// instead of sending it
    // in clear text.
    'upgrade-insecure-requests',
  ].join('; ')

  return [
    // 1 year. No includeSubDomains/preload on purpose: other *.przma.com
    // hosts have not been audited for HTTPS.
    { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
    { key: 'Content-Security-Policy', value: csp },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
    {
      key: 'Permissions-Policy',
      value: 'camera=(), microphone=(), geolocation=(), payment=()',
    },
  ]
}

export default function config(phase) {
  if (phase === PHASE_PRODUCTION_BUILD) assertSecureProductionEnv()
  const isProd = phase === PHASE_PRODUCTION_BUILD || phase === PHASE_PRODUCTION_SERVER

  /** @type {import('next').NextConfig} */
  const nextConfig = {
    reactStrictMode: true,
    // Required for a production Docker image: bundles only the server
    // files and node_modules actually needed at runtime into
    // .next/standalone, instead of shipping the entire node_modules tree
    // into the final container image.
    output: 'standalone',
    // Apache Arrow builds one tiny function from a string while writing data,
    // which the CSP (no 'unsafe-eval') blocks: nothing could be saved locally.
    // The same function without eval is put in its place.
    webpack(config, { webpack }) {
      config.plugins.push(
        new webpack.NormalModuleReplacementPlugin(/^\.\/(builder\/)?valid(\.mjs|\.js)?$/, (resource) => {
          if (/node_modules[\\/]apache-arrow/.test(resource.context)) {
            resource.request = fileURLToPath(new URL('./src/lib/pzdb/arrow-valid-csp.mjs', import.meta.url))
          }
        })
      )
      return config
    },
    poweredByHeader: false,
    // Chat attachments up to 100 MB pass through the rewrite below; its default
    // 30 s would cut a slow upload off.
    // And because the app has a middleware, Next cuts request bodies at 10 MB unless told otherwise.
    experimental: { proxyTimeout: 5 * 60 * 1000, middlewareClientMaxBodySize: '110mb' },
    async headers() {
      if (!isProd) return []
      return [{ source: '/:path*', headers: securityHeaders() }]
    },
    async rewrites() {
      return [
        {
          source: '/api/proxy/:path*',
          destination: `${process.env.NEXT_PUBLIC_API_URL || 'http://172.235.18.126:4201'}/:path*`,
        },
        // przma_backend (Keycloak-gated profile/registration/graphql API) —
        // separate server from the pzdb sandbox above (see profile-api.ts).
        // Routed server-side because przma_backend's endpoint.ex has no CORS
        // plug; a direct browser fetch to it is blocked by the browser
        // before Keycloak auth even runs. This rewrite makes the browser
        // request same-origin (to Next.js), which then forwards it
        // server-to-server where CORS doesn't apply.
        {
          source: '/api/przma-proxy/:path*',
          destination: `${process.env.NEXT_PUBLIC_PRZMA_API_URL || 'http://172.235.18.126:4200'}/:path*`,
        },
      ]
    },
  }
  return nextConfig
}
