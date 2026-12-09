// Fetches the real Arrow IPC endpoint and prints it as a readable table.
// Usage: node view_arrow.mjs [did]
import { tableFromIPC } from "apache-arrow";

const did = process.argv[2] || "did:przma:kc_test2";
const url = `http://localhost:4200/api/v1/spike/arrow?did=${encodeURIComponent(did)}`;

const res = await fetch(url);
const bytes = new Uint8Array(await res.arrayBuffer());
const table = tableFromIPC(bytes);

console.log(`\n${table.numRows} rows, schema: ${table.schema.fields.map((f) => f.name).join(", ")}\n`);
console.table(table.toArray().slice(0, 20).map((r) => r.toJSON()));
if (table.numRows > 20) console.log(`... and ${table.numRows - 20} more rows`);
