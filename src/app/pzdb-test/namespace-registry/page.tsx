'use client';

import { useState } from 'react';
import { blake3 } from '@noble/hashes/blake3.js';
import { canonicalizeJson, registerContext, resolveContext } from '@/lib/pzdb/namespace-registry';

const VAULT = `test_vault_${Math.random().toString(36).slice(2)}`;

// Computed independently via the REAL Rust `blake3` crate (cargo run, blake3 v1.8.6)
// for the exact same input string — this is the actual interop claim being tested,
// not just "some hash function produces consistent output."
const RUST_BLAKE3_OF_FOX = '54eb9a529fa1343a5b1e16eaade0c274d0b58e9d7a02b017f8fc01cbe0e2dfde';

export default function NamespaceRegistryTestPage() {
  const [log, setLog] = useState<string[]>([]);
  const [status, setStatus] = useState('idle');
  const append = (line: string) => setLog((prev) => [...prev, line]);

  const runTest = async () => {
    setLog([]);
    setStatus('running');
    try {
      // ── 1. Cross-language proof: JS @noble/hashes blake3 vs real Rust blake3 crate ──
      const input = 'the quick brown fox jumps over the lazy dog';
      const bytes = new TextEncoder().encode(input);
      const digest = blake3(bytes);
      const hex = Array.from(digest).map((b) => b.toString(16).padStart(2, '0')).join('');
      append(`1. JS blake3("${input}") -> ${hex}`);
      append(`   Rust  blake3("${input}") -> ${RUST_BLAKE3_OF_FOX}`);
      append(`   MATCH: ${hex === RUST_BLAKE3_OF_FOX}`);
      if (hex !== RUST_BLAKE3_OF_FOX) throw new Error('FAIL: JS and Rust BLAKE3 outputs differ — not real interop');
      if (hex.length !== 64) throw new Error(`FAIL: expected 64 hex chars (32 bytes), got ${hex.length}`);

      // ── 2. canonicalizeJson: key order doesn't matter ──
      const a = canonicalizeJson({ b: 2, a: 1 });
      const b = canonicalizeJson({ a: 1, b: 2 });
      append(`2. canonicalizeJson({b,a}) === canonicalizeJson({a,b}) -> ${a === b} (expect true)`);
      if (a !== b) throw new Error('FAIL: canonicalization should be key-order-independent');

      // ── 3. registerContext returns a blake3: ref, and re-registering the SAME ──
      //    context is a no-op (same hash, no duplicate row) — the actual dedup claim.
      const ctx = { '@vocab': 'https://example.org/test-vocab#', name: 'foo' };
      const ref1 = await registerContext(VAULT, ctx);
      append(`3. registerContext(ctx) -> ${ref1}`);
      if (!ref1.startsWith('blake3:')) throw new Error('FAIL: expected a blake3: prefixed ref');

      const ref2 = await registerContext(VAULT, ctx);
      append(`   registerContext(SAME ctx) again -> ${ref2} (expect identical: ${ref1 === ref2})`);
      if (ref1 !== ref2) throw new Error('FAIL: registering the same context twice should yield the same ref (determinism)');

      // ── 4. Different context -> different ref ──
      const ref3 = await registerContext(VAULT, { '@vocab': 'https://example.org/other#' });
      append(`4. registerContext(DIFFERENT ctx) -> ${ref3} (expect different from ${ref1}: ${ref3 !== ref1})`);
      if (ref3 === ref1) throw new Error('FAIL: different content should hash to a different ref');

      // ── 5. resolveContext round-trip: get the real object back from the ref ──
      const resolved = await resolveContext(VAULT, ref1);
      append(`5. resolveContext(${ref1}) -> ${JSON.stringify(resolved)}`);
      if (JSON.stringify(resolved) !== JSON.stringify(ctx)) {
        throw new Error('FAIL: resolved context does not match what was registered');
      }

      // ── 6. Plain URL context passes through unchanged, no registry lookup ──
      const plainUrl = 'https://www.w3.org/ns/activitystreams';
      const passthrough = await resolveContext(VAULT, plainUrl);
      append(`6. resolveContext(plain URL) -> ${passthrough} (expect unchanged)`);
      if (passthrough !== plainUrl) throw new Error('FAIL: plain URL context should pass through unchanged');

      // ── 7. Unresolvable ref returns null, not an error ──
      const missing = await resolveContext(VAULT, 'blake3:0000000000000000000000000000000000000000000000000000000000000000');
      append(`7. resolveContext(unknown ref) -> ${missing} (expect null)`);
      if (missing !== null) throw new Error('FAIL: unknown ref should resolve to null, not throw or return garbage');

      append('ALL PASS');
      setStatus('pass');
    } catch (e) {
      append(`ERROR: ${e instanceof Error ? e.message : String(e)}`);
      setStatus('fail');
    }
  };

  return (
    <main style={{ padding: 24, fontFamily: 'monospace' }}>
      <h1>pzdb namespace-registry.ts — live I/O + cross-language hash test</h1>
      <button onClick={runTest} data-testid="run-test">Run test</button>
      <p data-testid="status">status: {status}</p>
      <pre data-testid="log">{log.join('\n')}</pre>
    </main>
  );
}
