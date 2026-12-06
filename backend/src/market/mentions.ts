/**
 * Markets named in free text ("what about eth?", "tell me when SOL funding spikes"), by ticker or
 * by name. Shared by the chat and the watch parser.
 */
import { ASSETS } from './assets.js';

/** Tickers that are also everyday words: matched only in capitals (LINK, not "link"). */
const WORD_TICKERS = new Set(['LINK', 'RAY', 'HYPE', 'SUI', 'WIF', 'TRUMP']);
/** Names that are everyday words: matched only as written (Avalanche, not "avalanche"). */
const WORD_NAMES = new Set(['Avalanche', 'Bonk', 'Jupiter', 'Sui']);

export function mentionedMarkets(text: string): string[] {
  const out: string[] = [];
  for (const a of ASSETS) {
    const sym = new RegExp(`\\b${a.symbol}\\b`, WORD_TICKERS.has(a.symbol) ? '' : 'i');
    const name = new RegExp(`\\b(${a.name}${a.symbol === 'ETH' ? '|ether' : ''})\\b`, WORD_NAMES.has(a.name) ? '' : 'i');
    if (sym.test(text) || name.test(text)) out.push(a.symbol);
  }
  return out;
}

