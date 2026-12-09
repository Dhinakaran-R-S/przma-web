#!/usr/bin/env node
/**
 * Generates src/lib/backend/operations.generated.ts from the backend's
 * Absinthe type definitions, so every GraphQL document the frontend sends
 * uses names that exist in the backend schema (Absinthe exposes snake_case
 * Elixir names as camelCase, which hand-written strings repeatedly got wrong).
 *
 *   node scripts/gen-backend-operations.mjs <path-to>/przma_backend
 *
 * Read-only on the backend: it only reads lib/przma_web/graphql/**.
 * Re-run it whenever the backend schema changes, and commit the output.
 */
import fs from 'node:fs';
import path from 'node:path';

const backend = process.argv[2];
if (!backend) {
  console.error('usage: node scripts/gen-backend-operations.mjs <path-to-przma_backend>');
  process.exit(1);
}
const gqlDir = path.join(backend, 'lib/przma_web/graphql');
const files = [
  path.join(gqlDir, 'schema.ex'),
  ...fs.readdirSync(path.join(gqlDir, 'types')).map((f) => path.join(gqlDir, 'types', f)),
];
const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const src = files.map(read).join('\n');

const camel = (s) => s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
const pascal = (s) => {
  const c = camel(s);
  return c[0].toUpperCase() + c.slice(1);
};
const SCALARS = { string: 'String', integer: 'Int', boolean: 'Boolean', float: 'Float', upload: 'Upload', id: 'ID' };

/** Elixir type expression -> { gql: "[String!]!", base: "string", list, nonNull } */
function parseType(expr) {
  let e = expr.trim();
  let nonNull = false;
  let list = false;
  let itemNonNull = false;
  const nn = e.match(/^non_null\((.*)\)$/s);
  if (nn) {
    nonNull = true;
    e = nn[1].trim();
  }
  const ls = e.match(/^list_of\((.*)\)$/s);
  if (ls) {
    list = true;
    e = ls[1].trim();
    const inner = e.match(/^non_null\((.*)\)$/s);
    if (inner) {
      itemNonNull = true;
      e = inner[1].trim();
    }
  }
  const base = e.replace(/^:/, '');
  const name = SCALARS[base] ?? pascal(base);
  let gql = itemNonNull ? `${name}!` : name;
  if (list) gql = `[${gql}]`;
  if (nonNull) gql += '!';
  return { gql, base, name, list, nonNull, itemNonNull, scalar: base in SCALARS };
}

// ── objects and input objects ───────────────────────────────────────────
function blocks(kind) {
  const out = {};
  const re = new RegExp(`^  ${kind} :(\\w+) do\\n([\\s\\S]*?)^  end$`, 'gm');
  for (const m of src.matchAll(re)) out[m[1]] = m[2];
  return out;
}
function fieldsOf(body) {
  const fields = [];
  for (const m of body.matchAll(/^ {4}field :(\w+), ((?:[^\n]*?))(?: do)?$/gm)) {
    const expr = m[2].replace(/,\s*description:.*$/, '').trim();
    if (expr.startsWith('fn') || expr.startsWith('&')) continue;
    fields.push({ name: camel(m[1]), type: parseType(expr) });
  }
  return fields;
}
const objects = Object.fromEntries(
  Object.entries(blocks('object'))
    .filter(([n]) => !/_(queries|mutations|subscriptions)$/.test(n))
    .map(([n, b]) => [n, fieldsOf(b)])
);
const inputs = Object.fromEntries(Object.entries(blocks('input_object')).map(([n, b]) => [n, fieldsOf(b)]));

// ── root fields ─────────────────────────────────────────────────────────
function rootFields(body, kind) {
  const out = [];
  // each root field starts at 4-space `field :name, type` and runs to the next one
  const parts = body.split(/^(?= {4}field :)/m).filter((p) => /^ {4}field :/.test(p));
  for (const part of parts) {
    const head = part.match(/^ {4}field :(\w+), ([^\n]*?)(?: do)?\n/);
    if (!head) continue;
    const args = [];
    for (const a of part.matchAll(/^ {6}arg :(\w+), ([^\n]+)$/gm)) {
      args.push({ name: camel(a[1]), type: parseType(a[2]) });
    }
    out.push({ kind, field: camel(head[1]), returns: parseType(head[2].replace(/,.*$/, '')), args });
  }
  return out;
}

const ops = [];
const objBlocks = blocks('object');
for (const [n, b] of Object.entries(objBlocks)) {
  if (n.endsWith('_queries')) ops.push(...rootFields(b, 'query'));
  if (n.endsWith('_mutations')) ops.push(...rootFields(b, 'mutation'));
  if (n.endsWith('_subscriptions')) ops.push(...rootFields(b, 'subscription'));
}
const schema = read(path.join(gqlDir, 'schema.ex'));
const section = (kw) => schema.match(new RegExp(`^  ${kw} do\\n([\\s\\S]*?)^  end$`, 'm'))?.[1] ?? '';
ops.push(...rootFields(section('query'), 'query'));
ops.push(...rootFields(section('mutation'), 'mutation'));
// Subscription fields use `arg` inside the field body too.
ops.push(...rootFields(section('subscription'), 'subscription'));

// ── selection sets ──────────────────────────────────────────────────────
function selection(typeName, depth = 0) {
  const fields = objects[typeName];
  if (!fields) return '';
  const parts = [];
  for (const f of fields) {
    if (f.type.scalar) parts.push(f.name);
    else if (objects[f.type.base] && depth < 2) {
      const inner = selection(f.type.base, depth + 1);
      if (inner) parts.push(`${f.name} { ${inner} }`);
    }
  }
  return parts.join(' ');
}

// ── TypeScript output ───────────────────────────────────────────────────
const TS_SCALAR = { String: 'string', Int: 'number', Float: 'number', Boolean: 'boolean', ID: 'string', Upload: 'File | Blob' };
function tsType(t, input = false) {
  let base = TS_SCALAR[t.name];
  if (!base) base = t.name;
  if (t.list) base = `Array<${base}${t.itemNonNull ? '' : ' | null'}>`;
  return t.nonNull || input ? base : `${base} | null`;
}

let out = `/* eslint-disable */
// GENERATED by scripts/gen-backend-operations.mjs from the backend's Absinthe
// schema (przma_backend/lib/przma_web/graphql). Do not edit by hand —
// re-run the script when the backend schema changes.

`;

for (const [n, fields] of Object.entries(objects)) {
  out += `export interface ${pascal(n)} {\n`;
  for (const f of fields) out += `  ${f.name}?: ${tsType(f.type)};\n`;
  out += `}\n\n`;
}
for (const [n, fields] of Object.entries(inputs)) {
  out += `export interface ${pascal(n)} {\n`;
  for (const f of fields) out += `  ${f.name}${f.type.nonNull ? '' : '?'}: ${tsType({ ...f.type, nonNull: true }, true)};\n`;
  out += `}\n\n`;
}

const sorted = ops.sort((a, b) => a.field.localeCompare(b.field));
out += `export type OperationKind = 'query' | 'mutation' | 'subscription';\n\n`;
out += `export interface OperationDef {\n  kind: OperationKind;\n  document: string;\n  /** true when a variable is an Upload — send as multipart (see gql.ts). */\n  upload: boolean;\n}\n\n`;
out += `export const OPERATIONS = {\n`;
for (const o of sorted) {
  const vars = o.args.map((a) => `$${a.name}: ${a.type.gql}`).join(', ');
  const call = o.args.length ? `(${o.args.map((a) => `${a.name}: $${a.name}`).join(', ')})` : '';
  const sel = o.returns.scalar ? '' : ` { ${selection(o.returns.base)} }`;
  const doc = `${o.kind} ${pascal(o.field)}${vars ? `(${vars})` : ''} { ${o.field}${call}${sel} }`;
  const upload = o.args.some((a) => a.type.name === 'Upload');
  out += `  ${o.field}: { kind: '${o.kind}', document: ${JSON.stringify(doc)}, upload: ${upload} },\n`;
}
out += `} as const satisfies Record<string, OperationDef>;\n\n`;
out += `export type OperationName = keyof typeof OPERATIONS;\n\n`;

out += `export interface OperationVariables {\n`;
for (const o of sorted) {
  const body = o.args.map((a) => `${a.name}${a.type.nonNull ? '' : '?'}: ${tsType({ ...a.type, nonNull: true }, true)}`).join('; ');
  out += `  ${o.field}: { ${body} };\n`;
}
out += `}\n\n`;

out += `export interface OperationResult {\n`;
for (const o of sorted) out += `  ${o.field}: ${tsType(o.returns)};\n`;
out += `}\n`;

const target = path.resolve('src/lib/backend/operations.generated.ts');
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, out);
console.log(`wrote ${path.relative(process.cwd(), target)}: ${sorted.length} operations, ${Object.keys(objects).length} object types`);
