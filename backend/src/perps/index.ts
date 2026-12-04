export * from './types.js';

import type { PerpAdapter } from './types.js';

/** Registry of adapters by id. Empty until milestone 2 adds the paper adapter. */
export const adapters = new Map<string, PerpAdapter>();

export function getAdapter(id: string): PerpAdapter {
  const a = adapters.get(id);
  if (!a) throw new Error(`Perp adapter "${id}" is not available yet (milestone 2)`);
  return a;
}
