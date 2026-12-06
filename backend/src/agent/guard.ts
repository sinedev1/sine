/**
 * Advice-language guard. Agent output is information, not advice: no "you should buy/sell", no
 * recommendations, no price predictions, no promises about returns. Every LLM-written text passes
 * through this; a failure falls back to the template. The eval runs it over every message.
 *
 * The user's own words (their thesis) are quoted back to them and are excluded from the check.
 */

const RULES: Array<{ id: string; re: RegExp }> = [
  { id: 'should', re: /\b(you|we|i) (should|ought to|must|need to)\b/i },
  { id: 'should_bare', re: /\bshould (buy|sell|close|hold|add|reduce|exit|cut|take|stay|wait|keep|consider|short|long)\b/i },
  // "suggested" alone is allowed: the thesis drafter labels levels it proposes "suggested".
  { id: 'recommend', re: /\b(recommend|advise|urge)(s|ed|ing)?\b|\b(i|we|i'd|we'd) suggest\b|\bsuggest(s|ing)? (that )?you\b/i },
  { id: 'consider_action', re: /\bconsider(ing)? (closing|selling|buying|adding|reducing|exiting|cutting|taking|hedging|holding|shorting|averaging|moving your stop)\b/i },
  // "Short positions total $50M." describes a market (the pulse tool); "Short it here." is an instruction.
  { id: 'imperative_trade', re: /(^|[.!?]\s+)(buy|sell|close|hold|exit|short(?!\s+(positions?|side|sellers?|traders?|accounts?|interest|exposure|notional|value|share|book|term|is|are|was|were|has|have|at|on|of|and|or|vs|[\d$]))|add to|cut|take profit|average down|stay in|hang on|don'?t sell|don'?t close|don'?t panic)\b/i },
  { id: 'time_to', re: /\b(good|great|right|perfect|best) (time|moment|opportunity) to\b|\btime to (buy|sell|exit|close|add)\b/i },
  { id: 'prediction', re: /\b(will|is going to|is likely to|are likely to|should|could soon|expect(ed)? to) (rise|fall|drop|bounce|recover|rebound|rally|go up|go down|continue|reverse|break out|moon|crash|pump|dump)\b/i },
  { id: 'price_target', re: /\b(price target|my target|our target|upside to|downside to)\b/i },
  { id: 'certainty', re: /\b(guaranteed|can'?t lose|risk[- ]free|sure thing|definitely (go|rise|fall))\b/i },
  { id: 'returns_claim', re: /\b(improve|boost|increase|maximi[sz]e) (your )?(returns|profits?|gains)\b/i },
  { id: 'buy_the_dip', re: /\b(buy|buying) the dip\b/i },
];

export interface GuardResult {
  ok: boolean;
  violations: Array<{ rule: string; match: string }>;
}

/** Remove the user's own quoted words before checking. */
function stripQuoted(text: string, userWords: string[]): string {
  let out = text;
  for (const w of userWords) {
    const t = w.trim();
    if (t.length >= 8) out = out.split(t).join(' ');
  }
  // Text inside quotation marks is a quote of the user, not the agent's claim.
  return out.replace(/"[^"]{0,600}"|“[^”]{0,600}”/g, ' ');
}

export function checkAdvice(text: string, userWords: string[] = []): GuardResult {
  const t = stripQuoted(text, userWords);
  const violations: GuardResult['violations'] = [];
  for (const r of RULES) {
    const m = t.match(r.re);
    if (m) violations.push({ rule: r.id, match: m[0].trim() });
  }
  return { ok: violations.length === 0, violations };
}

/** Alerts carry no profit or loss figures (the user may hide numbers): no dollar amounts, no percent of collateral. */
export function mentionsPnl(text: string): boolean {
  return /\$\s?\d|\d\s?%\s+of (your |the )?collateral|\b(profit|loss|p&l|pnl)\b[^.]{0,25}\d/i.test(text);
}

/** Alerts are read on a phone card: one to three sentences, 280 characters at most. Longer text falls back to the template. */
export function checkAlertShape(text: string): boolean {
  const sentences = text.split(/(?<=[.!?])\s+/).filter((s) => s.trim().length > 0);
  return text.length > 20 && text.length <= 280 && sentences.length >= 1 && sentences.length <= 3;
}

/**
 * Chat, when the trader hides profit and loss: true when the text states a profit or loss amount.
 * Unlike mentionsPnl, a dollar price alone ("SOL is at $94") is allowed, because the chat writes
 * prices with a $ sign; dollar amounts tied to gains or losses, and percent of margin, are not.
 */
export function mentionsPnlAmount(text: string): boolean {
  return (
    /\d\s?%\s+(of|on) (your |the )?(collateral|margin)\b/i.test(text) ||
    /\b(profit|loss|losses|p&l|pnl|gains?)\b[^.]{0,25}\d/i.test(text) ||
    /\b(up|down|lost|made|gained|losing|making|earned|ahead|behind|in the red|in the green)\b[^.\d$]{0,12}\$\s?\d/i.test(text) ||
    /\$\s?[\d,]+(\.\d+)?\s*(profit|loss|gain|up|down|ahead|behind|in the red|in the green)\b/i.test(text)
  );
}
