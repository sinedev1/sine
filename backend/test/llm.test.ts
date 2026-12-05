/**
 * The live model loop, with the SDK client swapped for a scripted stand-in: no network, no key.
 * Checks the request shape (tiers, effort, caching, tool rounds, the final reply tool) and the cost.
 */
import { describe, expect, it } from 'vitest';
import { AnthropicLlm, costUsd, DEFAULT_MODELS, type LlmCallRecord, type LlmRequest } from '../src/agent/llm.js';

type Resp = { stop_reason: string; content: any[]; usage?: Partial<Record<string, number>> };

function scripted(responses: Resp[]) {
  const records: LlmCallRecord[] = [];
  const llm = new AnthropicLlm({ apiKey: 'test-key-not-used', onCall: (r) => void records.push(r) });
  const bodies: any[] = [];
  (llm as any).client = {
    messages: {
      create: async (body: any) => {
        bodies.push(structuredClone(body));
        const r = responses.shift();
        if (!r) throw new Error('no more scripted responses');
        return { ...r, usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, ...r.usage } };
      },
    },
  };
  return { llm, bodies, records };
}

const toolUse = (id: string, name: string, input: Record<string, unknown> = {}) => ({ type: 'tool_use', id, name, input });
const tools = [
  { name: 'get_price', description: 'price', input_schema: { type: 'object' as const, properties: {} } },
  { name: 'reply', description: 'answer', input_schema: { type: 'object' as const, properties: { text: { type: 'string' } } } },
];

const chatReq = (over: Partial<LlmRequest> = {}): LlmRequest => ({
  purpose: 'chat',
  tier: 'smart',
  effort: 'medium',
  maxToolRounds: 2,
  cache: true,
  finalTool: 'reply',
  system: 'SYSTEM',
  user: 'question',
  tools,
  runTool: async (name) => ({ ran: name }),
  maxTokens: 2000,
  timeoutMs: 5000,
  ...over,
});

describe('AnthropicLlm loop (scripted client)', () => {
  it('has a smart tier on Sonnet by default', () => {
    expect(DEFAULT_MODELS).toEqual({ fast: 'claude-haiku-5-5', smart: 'claude-sonnet-5-5', strong: 'claude-opus-5-5' });
  });

  it('chat: caches system and tools, uses the effort given, runs tools, and returns the reply tool input', async () => {
    const { llm, bodies, records } = scripted([
      { stop_reason: 'tool_use', content: [{ type: 'thinking', thinking: '', signature: 's' }, toolUse('t1', 'get_price', { market: 'SOL' })], usage: { cache_creation_input_tokens: 4000 } },
      { stop_reason: 'tool_use', content: [toolUse('t2', 'reply', { text: ' SOL is at $94. ', show_markets: ['SOL'] })], usage: { cache_read_input_tokens: 4000 } },
    ]);
    const r = await llm.complete(chatReq());
    expect(r).not.toBeNull();
    expect(r!.text).toBe('SOL is at $94.');
    expect(r!.final_input).toEqual({ text: ' SOL is at $94. ', show_markets: ['SOL'] });
    expect(r!.tool_calls).toEqual([{ name: 'get_price', input: { market: 'SOL' } }]);
    expect(r!.model).toBe('claude-sonnet-5-5');
    expect(bodies).toHaveLength(2);
    for (const b of bodies) {
      expect(b.model).toBe('claude-sonnet-5-5');
      expect(b.output_config).toEqual({ effort: 'medium' });
      expect(b.system).toEqual([{ type: 'text', text: 'SYSTEM', cache_control: { type: 'ephemeral' } }]);
      expect(b.cache_control).toEqual({ type: 'ephemeral' });
      expect(b.tools.map((t: any) => t.name)).toEqual(['get_price', 'reply']); // never changes inside an exchange
      expect(b.tool_choice).toEqual({ type: 'auto' });
    }
    // The assistant turn goes back unchanged (thinking block included), then the tool results.
    expect(bodies[1].messages[1].content[0].type).toBe('thinking');
    expect(bodies[1].messages[2].content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 't1', content: JSON.stringify({ ran: 'get_price' }) });
    // Cost counts uncached input, output, cache reads and cache writes.
    const expected = costUsd('claude-sonnet-5-5', 200, 100, 4000, 4000);
    expect(r!.usage).toMatchObject({ requests: 2, input_tokens: 200, output_tokens: 100, cache_read_tokens: 4000, cache_write_tokens: 4000 });
    expect(r!.usage.cost_usd).toBeCloseTo(expected, 10);
    expect(expected).toBeCloseTo((200 * 2 + 100 * 10 + 4000 * 0.1 + 4000 * 2 * 1.25) / 1e6, 10);
    expect(records[0]).toMatchObject({ purpose: 'chat', outcome: 'ok' });
  });

  it('chat: after the last tool round it asks for the answer in a system message, keeping the tool list', async () => {
    const { llm, bodies } = scripted([
      { stop_reason: 'tool_use', content: [toolUse('t1', 'get_price')] },
      { stop_reason: 'tool_use', content: [toolUse('t2', 'get_price')] },
      { stop_reason: 'tool_use', content: [toolUse('t3', 'reply', { text: 'Done.' })] },
    ]);
    const r = await llm.complete(chatReq({ maxToolRounds: 2 }));
    expect(r!.text).toBe('Done.');
    expect(bodies).toHaveLength(3);
    const last = bodies[2];
    expect(last.messages.at(-1)).toEqual({ role: 'system', content: 'No more lookups are available. Answer now by calling reply with what you have.' });
    expect(last.tools.map((t: any) => t.name)).toEqual(['get_price', 'reply']);
  });

  it('chat: a plain text answer is accepted when the model does not call the reply tool', async () => {
    const { llm } = scripted([{ stop_reason: 'end_turn', content: [{ type: 'text', text: 'SOL is at $94.' }] }]);
    const r = await llm.complete(chatReq());
    expect(r).toMatchObject({ text: 'SOL is at $94.', final_input: null });
  });

  it('chat: no answer after the last round falls back (null)', async () => {
    const { llm, records } = scripted([
      { stop_reason: 'tool_use', content: [toolUse('t1', 'get_price')] },
      { stop_reason: 'tool_use', content: [toolUse('t2', 'get_price')] },
    ]);
    expect(await llm.complete(chatReq({ maxToolRounds: 1 }))).toBeNull();
    expect(records[0]!.outcome).toBe('error');
  });

  it('other purposes keep low effort, no caching, two tool rounds and no tools on the last round', async () => {
    const { llm, bodies } = scripted([
      { stop_reason: 'tool_use', content: [toolUse('t1', 'get_price')] },
      { stop_reason: 'tool_use', content: [toolUse('t2', 'get_price')] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Alert text.' }] },
    ]);
    const r = await llm.complete({ purpose: 'alert', tier: 'fast', system: 'S', user: 'u', tools: [tools[0]!], runTool: async () => ({}), maxTokens: 500, timeoutMs: 5000 });
    expect(r!.text).toBe('Alert text.');
    expect(bodies.map((b) => b.output_config.effort)).toEqual(['low', 'low', 'low']);
    expect(bodies[0].system).toBe('S');
    expect(bodies[0].cache_control).toBeUndefined();
    expect(bodies[0].model).toBe('claude-haiku-5-5');
    expect(bodies[2].tools).toBeUndefined();
  });

  it('a refusal falls back (null)', async () => {
    const { llm, records } = scripted([{ stop_reason: 'refusal', content: [] }]);
    expect(await llm.complete(chatReq())).toBeNull();
    expect(records[0]!.outcome).toBe('refusal');
  });
});
