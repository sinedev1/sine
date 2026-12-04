/**
 * Agent evaluation over the scripted price-path scenarios (offline, in-memory database).
 *
 * For each scenario it checks:
 *   1. the expected triggers fire and the expected ones notify (same lists as npm run harness);
 *   2. every trigger kind that gets an agent message has one message per firing;
 *   3. every alert, check-in message and check-in card sentence passes the advice guard
 *      (no "should", no recommendation, no prediction, no price target, no returns claim),
 *      with the user's own thesis words excluded;
 *   4. alerts have the right shape (1 to 5 sentences, at most 900 characters).
 *
 * By default model output comes from recorded responses in fixtures/llm (FixtureLlm, no
 * network); a feature with no recording uses its template. --template forces the template
 * path for everything. It never calls the Claude API.
 *
 *   npm run eval [-- --template] [-- <scenario name>]
 */
import { ALERT_KINDS } from '../src/agent/messages.js';
import { checkAdvice, checkAlertShape } from '../src/agent/guard.js';
import { FixtureLlm, OffLlm, type Llm } from '../src/agent/llm.js';
import { LLM_FIXTURES_DIR } from '../src/services.js';
import { runScenario, type Scenario } from '../src/sim/harness.js';
import { SCENARIOS, recordedSolScenario } from '../src/sim/scenarios.js';

const args = process.argv.slice(2);
const templateOnly = args.includes('--template');
const only = args.find((a) => !a.startsWith('--'));
const makeLlm = (): Llm => (templateOnly ? new OffLlm() : new FixtureLlm(LLM_FIXTURES_DIR));

function userWords(s: Scenario, entry: number): string[] {
  const t = typeof s.thesis === 'function' ? s.thesis(entry) : s.thesis;
  return t?.reasoning ? [t.reasoning] : [];
}

function strings(x: unknown, out: string[] = []): string[] {
  if (typeof x === 'string') out.push(x);
  else if (Array.isArray(x)) x.forEach((v) => strings(v, out));
  else if (x && typeof x === 'object') Object.entries(x).forEach(([k, v]) => k !== 'in_your_words' && k !== 'id' && strings(v, out));
  return out;
}

const all = [...SCENARIOS, recordedSolScenario()].filter((s) => !only || s.name === only);
let failed = 0;
let messagesChecked = 0;
const generators: Record<string, number> = {};

for (const s of all) {
  const r = await runScenario(s, { llm: makeLlm() });
  const problems: string[] = [];
  if (s.name !== 'recorded_sol_72h' && !r.ok) {
    problems.push(`triggers: fired=[${r.firedKinds.join(', ')}] notified=[${r.notifiedKinds.join(', ')}] status=${r.positionStatus}; expected fired=[${s.expect.fired.join(', ')}] notified=[${s.expect.notified.join(', ')}] status=${s.expect.position_status ?? '-'}`);
  }
  const words = userWords(s, s.initial_price);
  const alerts = r.messages.filter((m) => m.type === 'alert');
  for (const kind of new Set(r.firedKinds.filter((k) => (ALERT_KINDS as readonly string[]).includes(k)))) {
    const want = r.firedKinds.filter((k) => k === kind).length;
    const got = alerts.filter((m) => m.kind === kind).length;
    if (got !== want) problems.push(`${kind}: ${want} fired, ${got} messages`);
  }
  for (const m of r.messages) {
    messagesChecked++;
    generators[m.generator] = (generators[m.generator] ?? 0) + 1;
    const g = checkAdvice(m.body, words);
    if (!g.ok) problems.push(`${m.kind} (${m.generator}) advice language: ${g.violations.map((v) => `${v.rule} "${v.match}"`).join(', ')}`);
    if (m.type === 'alert' && !checkAlertShape(m.body)) problems.push(`${m.kind} (${m.generator}) wrong shape: ${m.body.length} chars`);
  }
  for (const c of r.checkins as Array<Record<string, any>>) {
    for (const text of strings(c?.card)) {
      const g = checkAdvice(text, words);
      if (!g.ok) problems.push(`check-in card advice language: ${g.violations.map((v) => v.rule).join(', ')} in "${text.slice(0, 80)}"`);
    }
  }
  const ok = problems.length === 0;
  if (!ok) failed++;
  const gens = r.messages.map((m) => `${m.kind}:${m.generator}`).join(', ');
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${s.name.padEnd(38)} fired=[${r.firedKinds.join(', ')}] messages=[${gens}] checkins=${r.checkins.length}`);
  for (const p of problems) console.log(`     ${p}`);
}

console.log(`\n${all.length - failed}/${all.length} scenarios pass; ${messagesChecked} messages checked (${Object.entries(generators).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}); mode=${templateOnly ? 'template' : 'fixtures'}`);
process.exit(failed ? 1 : 0);
