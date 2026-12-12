import { describe, expect, it, vi } from 'vitest';
import { createMcpFetchHandler } from '../src/fetchHandler.ts';
import { MAX_ARGUMENT_CHARS, resultCount, toolCallsIn, UsageLog, type UsageLogBatch } from '../src/util/usageLog.ts';

const text = (data: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(data) }] });
const at = new Date('2026-12-08T14:37:52.123Z');

function logWith(status = 204) {
  const batches: UsageLogBatch[] = [];
  const send = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    batches.push(JSON.parse(String(init?.body)));
    return new Response(null, { status });
  });
  const log = new UsageLog({ url: 'https://portal.test/api/mcp-log', version: '0.2.0', maxCalls: 3, send: send as typeof fetch, now: () => at });
  return { log, send, batches };
}

describe('usage log', () => {
  it('keeps the tool, its arguments, results, error and time to the minute, and nothing else', async () => {
    const { log, send, batches } = logWith();
    log.record({ tool: 'search_documents', args: { query: 'peper', page: 2 }, result: text({ total: 1234 }), ms: 812.4 });
    log.record({ tool: 'get_scan', args: { scan_id: 'NL-HaNA_1.04.02_1968_0347' }, result: { isError: true, content: [] }, ms: 40 });
    await log.flush();

    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![0]).toBe('https://portal.test/api/mcp-log');
    expect(batches[0]).toEqual({
      version: '0.2.0',
      dropped: 0,
      calls: [
        { time: '2026-12-08T14:37', tool: 'search_documents', arguments: '{"query":"peper","page":2}', results: 1234, error: false, ms: 812 },
        { time: '2026-12-08T14:37', tool: 'get_scan', arguments: '{"scan_id":"NL-HaNA_1.04.02_1968_0347"}', results: null, error: true, ms: 40 },
      ],
    });
  });

  it('sends one request for all calls, and none when there were none', async () => {
    const { log, send } = logWith();
    await log.flush();
    expect(send).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) log.record({ tool: 'globalise_about', args: {}, result: text({}), ms: 1 });
    await Promise.all([log.flush(), log.flush()]);
    expect(send).toHaveBeenCalledOnce();
  });

  it('cuts long arguments, and counts the calls above the buffer as dropped', async () => {
    const { log, batches } = logWith();
    for (let i = 0; i < 5; i++) log.record({ tool: 'search_documents', args: { query: 'x'.repeat(5000) }, result: text({ total: i }), ms: 1 });
    await log.flush();
    expect(batches[0]!.calls).toHaveLength(3);
    expect(batches[0]!.calls[0]!.arguments).toHaveLength(MAX_ARGUMENT_CHARS);
    expect(batches[0]!.dropped).toBe(2);
  });

  it('tries a batch again when the portal is down, not when it refuses it', async () => {
    const down = logWith(503);
    down.log.record({ tool: 'globalise_about', args: {}, result: text({}), ms: 1 });
    await down.log.flush();
    await down.log.flush();
    expect(down.send).toHaveBeenCalledTimes(2);

    const refused = logWith(400);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    refused.log.record({ tool: 'globalise_about', args: {}, result: text({}), ms: 1 });
    await refused.log.flush();
    await refused.log.flush();
    expect(refused.send).toHaveBeenCalledOnce();
  });

  it('keeps the calls that fit, oldest first, when a batch comes back', async () => {
    const { log, send, batches } = logWith();
    send.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    log.record({ tool: 'a', args: {}, result: text({}), ms: 1 });
    log.record({ tool: 'b', args: {}, result: text({}), ms: 1 });
    await log.flush();
    log.record({ tool: 'c', args: {}, result: text({}), ms: 1 });
    log.record({ tool: 'd', args: {}, result: text({}), ms: 1 });
    await log.flush();
    expect(batches.at(-1)!.calls.map((c) => c.tool)).toEqual(['a', 'b', 'c']);
    expect(batches.at(-1)!.dropped).toBe(1);
  });
});

describe('result counts', () => {
  it('reads the number of results of each search tool', () => {
    expect(resultCount('search_documents', text({ total: '10000+' }))).toBe(10000);
    expect(resultCount('count_mentions', text({ documents_matching: 0 }))).toBe(0);
    expect(resultCount('analyze_distribution', text({ matching_documents: 17 }))).toBe(17);
    expect(resultCount('map_documents', text({ matching_documents: 5 }))).toBe(5);
    expect(resultCount('analyze_persons', text({ persons_matching: 9 }))).toBe(9);
    expect(resultCount('search_reference_data', text({ results: { persons: [1, 2], persons_total: 40, places: [1] } }))).toBe(41);
  });

  it('has none for lookups, errors and answers that are not JSON', () => {
    expect(resultCount('get_scan', text({ total: 3 }))).toBeNull();
    expect(resultCount('search_documents', { isError: true, content: [{ type: 'text', text: '{"total":3}' }] })).toBeNull();
    expect(resultCount('search_documents', { content: [{ type: 'text', text: 'not json' }] })).toBeNull();
  });

  it('finds the tool calls in a JSON-RPC message or batch', () => {
    const calls = toolCallsIn([
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_record', arguments: { id: 'GLOB2_937' } } },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
    ]);
    expect([...calls]).toEqual([[1, { tool: 'get_record', args: { id: 'GLOB2_937' } }]]);
  });
});

describe('the endpoint with a usage log', () => {
  const post = (body: unknown) =>
    new Request('http://localhost/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18', 'X-Forwarded-For': '203.0.113.7' },
      body: JSON.stringify(body),
    });

  it('logs a tool call, without the address of the client', async () => {
    const { log, batches } = logWith();
    const handle = createMcpFetchHandler({ requestsPerMinute: 0, usageLog: log });
    const response = await handle(post({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'globalise_about', arguments: { topic: 'limitations' } } }));
    expect(response.status).toBe(200);
    expect((await response.json()).result.isError).toBeUndefined();

    await vi.waitFor(async () => {
      await log.flush();
      expect(batches).toHaveLength(1);
    });
    expect(batches[0]!.calls).toEqual([{ time: '2026-12-08T14:37', tool: 'globalise_about', arguments: '{"topic":"limitations"}', results: null, error: false, ms: expect.any(Number) }]);
    expect(JSON.stringify(batches)).not.toContain('203.0.113.7');
  });

  it('logs nothing for messages that are not tool calls', async () => {
    const { log, send } = logWith();
    const handle = createMcpFetchHandler({ requestsPerMinute: 0, usageLog: log });
    await handle(post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
    await log.flush();
    expect(send).not.toHaveBeenCalled();
  });
});
