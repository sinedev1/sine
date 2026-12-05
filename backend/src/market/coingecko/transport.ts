import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export type QueryParams = Record<string, string | number | boolean | undefined>;

export interface CgRequest {
  /** Path below /api/v3, starting with "/". */
  path: string;
  params?: QueryParams;
}

export interface CgResponse {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

/** Something that can answer a CoinGecko request: the live API or recorded fixtures. */
export interface Transport {
  readonly mode: 'live' | 'fixture';
  send(req: CgRequest): Promise<CgResponse>;
}

export function normalizeParams(params: QueryParams = {}): Array<[string, string]> {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => [k, String(v)] as [string, string])
    .sort(([a], [b]) => a.localeCompare(b));
}

/** Stable fixture filename for a request, e.g. derivatives__coin_ids-solana_contract_type-perpetual.json */
export function fixtureName(req: CgRequest): string {
  const base = req.path.replace(/^\//, '').replace(/[^a-zA-Z0-9]+/g, '_');
  const query = normalizeParams(req.params)
    .map(([k, v]) => `${k}-${v}`)
    .join('_')
    .replace(/[^a-zA-Z0-9_.-]+/g, '-');
  const name = `${base}${query ? `__${query}` : ''}`;
  // File names are capped at 255 bytes; long ones (many coin IDs) keep a prefix plus a hash.
  if (name.length <= 180) return `${name}.json`;
  return `${name.slice(0, 160)}_${createHash('sha256').update(name).digest('hex').slice(0, 16)}.json`;
}

export interface FixtureFile {
  request: { path: string; params: Record<string, string> };
  recorded_at: string;
  status: number;
  body: unknown;
}

export class FixtureMissingError extends Error {
  constructor(public readonly file: string) {
    super(`No recorded CoinGecko fixture for this request (${file}). Run "npm run fixtures:record" with a key.`);
    this.name = 'FixtureMissingError';
  }
}

/** Serves recorded responses from disk. Never touches the network. */
export class FixtureTransport implements Transport {
  readonly mode = 'fixture' as const;
  constructor(private readonly dir: string) {}

  async send(req: CgRequest): Promise<CgResponse> {
    const file = path.join(this.dir, fixtureName(req));
    if (!existsSync(file)) throw new FixtureMissingError(path.basename(file));
    const fixture = JSON.parse(readFileSync(file, 'utf8')) as FixtureFile;
    return { status: fixture.status, body: fixture.body };
  }
}

export interface LiveTransportOptions {
  baseUrl: string;
  /** Header name for the key: x-cg-pro-api-key or x-cg-demo-api-key. */
  keyHeader: string;
  apiKey: string;
  timeoutMs?: number;
}

/** Calls the real API. The key goes in a header and is never logged. */
export class LiveTransport implements Transport {
  readonly mode = 'live' as const;
  constructor(private readonly opts: LiveTransportOptions) {}

  async send(req: CgRequest): Promise<CgResponse> {
    const url = new URL(this.opts.baseUrl + req.path);
    for (const [k, v] of normalizeParams(req.params)) url.searchParams.set(k, v);
    const res = await fetch(url, {
      headers: { accept: 'application/json', [this.opts.keyHeader]: this.opts.apiKey },
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15_000),
    });
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // leave as text
    }
    const headers: Record<string, string> = {};
    const retryAfter = res.headers.get('retry-after');
    if (retryAfter) headers['retry-after'] = retryAfter;
    return { status: res.status, body, headers };
  }
}

/** Wraps another transport and writes every successful response to the fixtures directory. */
export class RecordingTransport implements Transport {
  readonly mode: 'live' | 'fixture';
  constructor(
    private readonly inner: Transport,
    private readonly dir: string,
  ) {
    this.mode = inner.mode;
  }

  async send(req: CgRequest): Promise<CgResponse> {
    const res = await this.inner.send(req);
    // /key reports account usage; it is not market data and is not needed offline.
    if (res.status === 200 && req.path !== '/key') {
      mkdirSync(this.dir, { recursive: true });
      const fixture: FixtureFile = {
        request: { path: req.path, params: Object.fromEntries(normalizeParams(req.params)) },
        recorded_at: new Date().toISOString(),
        status: res.status,
        body: res.body,
      };
      writeFileSync(path.join(this.dir, fixtureName(req)), JSON.stringify(fixture) + '\n');
    }
    return res;
  }
}
