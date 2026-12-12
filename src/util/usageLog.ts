// The usage log: which tools are called, with which arguments, and how many results they found.
// Nothing that says who called them: no address, client, session or user agent. The calls are
// collected in memory and sent to the portal in one request a minute (it keeps them in SQLite),
// so the MCP and the portal never wait for each other. See README, "Usage log".

export interface ToolCall {
  /** UTC, to the minute: enough to see when, not who. */
  time: string;
  tool: string;
  /** The arguments as JSON, cut to MAX_ARGUMENT_CHARS. */
  arguments: string;
  /** What the tool found (documents, persons, records), when it says; otherwise null. */
  results: number | null;
  error: boolean;
  ms: number;
}

export interface UsageLogBatch {
  version: string;
  calls: ToolCall[];
  /** Calls not kept because the buffer was full. */
  dropped: number;
}

export interface UsageLogOptions {
  /** Where the batches go (the portal's /api/mcp-log). */
  url: string;
  version: string;
  intervalMs?: number;
  /** Calls kept between two sends; more are dropped (and counted). */
  maxCalls?: number;
  timeoutMs?: number;
  send?: typeof fetch;
  now?: () => Date;
}

export const MAX_ARGUMENT_CHARS = 1000;

export const toMinute = (time: Date): string => time.toISOString().slice(0, 16);

export class UsageLog {
  private calls: ToolCall[] = [];
  private dropped = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private sending: Promise<void> | undefined;
  private readonly options: Required<UsageLogOptions>;

  constructor(options: UsageLogOptions) {
    this.options = { intervalMs: 60_000, maxCalls: 1000, timeoutMs: 10_000, send: fetch, now: () => new Date(), ...options };
  }

  /** Sends the calls every interval; the timer does not keep the process alive. */
  start(): this {
    this.timer ??= setInterval(() => void this.flush(), this.options.intervalMs);
    this.timer.unref?.();
    return this;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  record(call: { tool: string; args: unknown; result: unknown; ms: number }) {
    if (this.calls.length >= this.options.maxCalls) {
      this.dropped++;
      return;
    }
    this.calls.push({
      time: toMinute(this.options.now()),
      tool: call.tool.slice(0, 64),
      arguments: argumentsText(call.args),
      results: resultCount(call.tool, call.result),
      error: isError(call.result),
      ms: Math.max(0, Math.round(call.ms)),
    });
  }

  /** Sends what was collected, in one request. Never throws: a log that can't be sent is not the user's concern. */
  flush(): Promise<void> {
    // One send at a time: a slow portal must not get a pile of requests.
    this.sending ??= this.send().finally(() => (this.sending = undefined));
    return this.sending;
  }

  private async send() {
    if (!this.calls.length && !this.dropped) return;
    const batch: UsageLogBatch = { version: this.options.version, calls: this.calls, dropped: this.dropped };
    this.calls = [];
    this.dropped = 0;
    try {
      const response = await this.options.send(this.options.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(batch),
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
      // A rejected batch (4xx) would be rejected again; a portal that is down or busy is tried again.
      if (response.status >= 500 || response.status === 429) this.putBack(batch);
      else if (!response.ok) console.warn(`The usage log was refused by ${this.options.url}: ${response.status}`);
    } catch (error) {
      this.putBack(batch);
      console.warn(`The usage log could not be sent to ${this.options.url}:`, error instanceof Error ? error.message : error);
    }
  }

  // In order, and as many as fit, as record() does: the buffer stays bounded however long the portal is away.
  private putBack(batch: UsageLogBatch) {
    const all = [...batch.calls, ...this.calls];
    this.calls = all.slice(0, this.options.maxCalls);
    this.dropped += batch.dropped + all.length - this.calls.length;
  }
}

function argumentsText(args: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(args ?? {});
  } catch {
    text = '{}';
  }
  return text.slice(0, MAX_ARGUMENT_CHARS);
}

function isError(result: unknown): boolean {
  return !result || typeof result !== 'object' || (result as { isError?: boolean }).isError === true;
}

// The field in which each tool gives its number of results. Tools that look up one thing
// (get_scan, get_record, …) have none. Only these answers are parsed, so a large scan isn't.
const COUNT_FIELDS: Record<string, string[]> = {
  search_documents: ['total'],
  count_mentions: ['documents_matching'],
  analyze_distribution: ['matching_documents'],
  map_documents: ['matching_documents'],
  analyze_persons: ['persons_matching'],
};

/** The number of results a tool reports, or null when it reports none (or failed). */
export function resultCount(tool: string, result: unknown): number | null {
  if (isError(result)) return null;
  const fields = COUNT_FIELDS[tool];
  if (!fields && tool !== 'search_reference_data') return null;
  const text = (result as { content?: { type?: string; text?: string }[] }).content?.find((c) => c.type === 'text')?.text;
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text ?? '');
  } catch {
    return null;
  }
  if (tool === 'search_reference_data') return referenceDataCount(data.results);
  for (const field of fields!) {
    const value = data[field];
    // search_documents says "10000+" above the counting limit of Elasticsearch.
    const count = typeof value === 'number' ? value : typeof value === 'string' ? Number.parseInt(value, 10) : Number.NaN;
    if (Number.isFinite(count)) return count;
  }
  return null;
}

// search_reference_data lists the records per kind (persons, places, …), with `<kind>_total`
// when there are more than it lists.
function referenceDataCount(results: unknown): number | null {
  if (!results || typeof results !== 'object') return null;
  const out = results as Record<string, unknown>;
  let total = 0;
  for (const [key, value] of Object.entries(out)) {
    if (!Array.isArray(value)) continue;
    const all = out[`${key}_total`];
    total += typeof all === 'number' ? all : value.length;
  }
  return total;
}

/** The tool calls in a JSON-RPC message (or batch), by request id. */
export function toolCallsIn(body: unknown): Map<string | number, { tool: string; args: unknown }> {
  const calls = new Map<string | number, { tool: string; args: unknown }>();
  for (const message of Array.isArray(body) ? body : [body]) {
    if (message?.method !== 'tools/call' || message.id === undefined || message.id === null) continue;
    const tool = message.params?.name;
    if (typeof tool === 'string') calls.set(message.id, { tool, args: message.params?.arguments });
  }
  return calls;
}

/** The results in a JSON-RPC response (or batch), by request id; an error response has none. */
export function resultsIn(body: unknown): Map<string | number, unknown> {
  const results = new Map<string | number, unknown>();
  for (const message of Array.isArray(body) ? body : [body]) {
    if (message && typeof message === 'object' && 'id' in message) results.set(message.id, message.result);
  }
  return results;
}
