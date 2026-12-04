/** Write the OpenAPI spec to backend/openapi.json (offline, in-memory database). */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { createApp } from '../src/api/app.js';
import { BACKEND_ROOT, config } from '../src/config.js';
import { buildServices } from '../src/services.js';

const services = await buildServices({ ...config, offline: true, pgliteDir: 'memory' });
const app = createApp(services);
const res = await app.request('/openapi.json');
const out = path.join(BACKEND_ROOT, 'openapi.json');
writeFileSync(out, JSON.stringify(await res.json(), null, 2) + '\n');
await services.close();
console.log(`wrote ${out}`);
