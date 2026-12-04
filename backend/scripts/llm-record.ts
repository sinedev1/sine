/**
 * Records real Claude responses as fixtures in fixtures/llm, for the eval, the tests and
 * offline demos. This is the only script that spends API credit, so it is capped and asks for
 * an explicit flag:
 *
 *   npm run llm:record -- --yes [--only alert,checkin,thesis_draft,digest]
 *
 * One paper position on an in-memory database with a scripted price path: a thesis draft
 * (fast model), an unusual-move alert (fast), a close check-in (strong) and a recap (fast).
 * At most LLM_MAX_REQUESTS requests in total (default 8; each feature makes 1 to 3). Token use
 * and cost are printed per call and in total. Keys come from the root .env and are never printed.
 */
import { config } from '../src/config.js';
import { AnthropicLlm } from '../src/agent/llm.js';
import { LLM_FIXTURES_DIR } from '../src/services.js';
import { Harness } from '../src/sim/harness.js';

const args = process.argv.slice(2);
if (!args.includes('--yes')) {
  console.error('This calls the Claude API and spends credit. Re-run with --yes.');
  process.exit(2);
}
if (!config.llm.apiKey) {
  console.error('ANTHROPIC_API_KEY is not set (root .env).');
  process.exit(2);
}
const onlyArg = args[args.indexOf('--only') + 1];
const only = args.includes('--only') && onlyArg ? new Set(onlyArg.split(',')) : null;
const want = (f: string) => !only || only.has(f);
const maxRequests = Number(process.env.LLM_MAX_REQUESTS ?? 8);

const llm = new AnthropicLlm({
  apiKey: config.llm.apiKey,
  maxRequests,
  recordDir: LLM_FIXTURES_DIR,
  models: config.llm.models,
  logger: (m) => console.log(m),
});

const h = await new Harness('2026-12-01T12:00:00.000Z').init(
  { SOL: { price: 100, dailyStdevPct: 4 }, BTC: { price: 50_000, dailyStdevPct: 3 }, ETH: { price: 2_000, dailyStdevPct: 4 } },
  { llm, checkinBudgetMs: 1800 },
);
try {
  await h.signIn();
  const pid = (await h.trade('SOL', 'long', 100, 3)).position_id;
  const text = 'SOL has held the 95-100 range for two weeks and I expect a move back to 115 over the next two weeks. If it closes below 85 the range has broken and I am wrong.';
  if (want('thesis_draft')) {
    const d = await h.call('POST', `/positions/${pid}/thesis/draft`, { text });
    console.log(`\n== thesis draft (${d.body.drafter})\n${JSON.stringify(d.body.draft, null, 2)}\nnotes: ${JSON.stringify(d.body.notes)}`);
  }
  await h.call('PUT', `/positions/${pid}/thesis`, {
    reasoning: text,
    horizon: { days: 14 },
    target: 115,
    invalidations: [{ type: 'price_level', params: { price: 85, direction: 'below' } }],
  });
  await h.services.engine.drain();

  h.clock.advanceMinutes(120);
  h.feed.set('SOL', { price: want('alert') ? 90.5 : 96 }); // -9.5% with a 4% daily sd: abnormal_move
  await h.tick();
  const alerts = (await h.call('GET', '/agent/feed')).body.messages;
  for (const m of alerts) console.log(`\n== alert ${m.kind} (${m.generator}${m.model ? ` ${m.model}` : ''})\n${m.body}`);

  if (want('checkin')) {
    const c = await h.call('GET', `/positions/${pid}/close/checkin`);
    console.log(`\n== check-in returned in ${c.body.generated_in_ms} ms (${c.body.message?.generator}); waiting for the model`);
    await h.services.checkins.drain();
    const again = (await h.call('GET', `/agent/feed?position_id=${pid}`)).body.messages.find((m: any) => m.kind === 'close_checkin');
    console.log(`== check-in (${again?.generator}${again?.model ? ` ${again.model}` : ''})\n${again?.body}`);
  }

  if (want('digest')) {
    const d = await h.call('POST', '/digests');
    console.log(`\n== recap (${d.body.generator}${d.body.model ? ` ${d.body.model}` : ''})\n${d.body.body}`);
  }
} finally {
  await h.shutdown();
  const t = llm.stats();
  console.log(`\nTotal: ${t.requests} requests, ${t.input_tokens} input tokens, ${t.output_tokens} output tokens, about $${t.cost_usd.toFixed(4)}. Fixtures in ${LLM_FIXTURES_DIR}.`);
}
