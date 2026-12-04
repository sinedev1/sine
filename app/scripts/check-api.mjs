// Checks the app's API client against the backend contract.
// Every operation in backend/openapi.json must appear in src/api/client.ts as
// Ok<"/path", "method">. Run `npm run gen:api` first so schema.d.ts is current;
// then `npx tsc --noEmit` checks the request and response shapes.
// Usage: node scripts/check-api.mjs [path/to/openapi.json]
import fs from "node:fs";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const specPath = process.argv[2] ?? path.join(here, "../../backend/openapi.json");
const spec = JSON.parse(fs.readFileSync(specPath, "utf8"));
const client = fs.readFileSync(path.join(here, "../src/api/client.ts"), "utf8");

const ops = [];
for (const [p, item] of Object.entries(spec.paths)) {
  for (const m of ["get", "post", "put", "delete", "patch"]) if (item[m]) ops.push([p, m]);
}
const missing = ops.filter(([p, m]) => !client.includes(`Ok<"${p}", "${m}">`));
const extra = [...client.matchAll(/Ok<"([^"]+)", "(\w+)">/g)]
  .map((x) => [x[1], x[2]])
  .filter(([p, m]) => !spec.paths[p]?.[m]);

console.log(`${ops.length} operations in the contract, ${ops.length - missing.length} covered by the client.`);
for (const [p, m] of missing) console.log(`  missing: ${m.toUpperCase()} ${p}`);
for (const [p, m] of extra) console.log(`  not in contract: ${m.toUpperCase()} ${p}`);
process.exit(missing.length || extra.length ? 1 : 0);
