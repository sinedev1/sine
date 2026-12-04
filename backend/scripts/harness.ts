/**
 * Runs every scripted price-path scenario (offline, in-memory database) and prints which
 * triggers fired and which would notify, against the expected lists.
 *
 *   npm run harness [-- <scenario name>]
 */
import { runScenario } from '../src/sim/harness.js';
import { SCENARIOS, recordedSolScenario } from '../src/sim/scenarios.js';

const only = process.argv[2];
const all = [...SCENARIOS, recordedSolScenario()].filter((s) => !only || s.name === only);
let failed = 0;
for (const s of all) {
  const r = await runScenario(s);
  const mark = s.name === 'recorded_sol_72h' ? 'info' : r.ok ? 'ok  ' : 'FAIL';
  if (mark === 'FAIL') failed++;
  console.log(`${mark} ${s.name.padEnd(38)} fired=[${r.firedKinds.join(', ')}] notified=[${r.notifiedKinds.join(', ')}] status=${r.positionStatus ?? '-'}`);
  if (mark === 'FAIL') console.log(`     expected fired=[${s.expect.fired.join(', ')}] notified=[${s.expect.notified.join(', ')}] status=${s.expect.position_status ?? '-'}`);
}
console.log(`${all.length - failed}/${all.length} scenarios as expected`);
process.exit(failed ? 1 : 0);
