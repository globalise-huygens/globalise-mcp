// A Web-standard (Request -> Response) MCP endpoint. Runs standalone (src/http.ts, via srvx) and
// can be mounted unchanged in a TanStack Start server route or any other fetch-based server.
//
// Stateless: every request gets a fresh server + transport, so instances can be scaled
// horizontally behind a load balancer (Traefik) without sticky sessions.

import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { createServer, SERVER_NAME, SERVER_VERSION } from './server.ts';
import { RateLimiter } from './util/rateLimit.ts';

export interface McpHandlerOptions {
  /** Path the MCP endpoint is served on. */
  path?: string;
  /** Tool calls (and other requests) per client per minute. 0 disables the limiter (e.g. when Traefik limits). */
  requestsPerMinute?: number;
  /** Header with the client address set by the reverse proxy. */
  clientIpHeader?: string;
  /**
   * How many reverse proxies in front of this server add the address they got the request from to
   * that header (default 1: nginx or Traefik). The client is the address that the outermost of them
   * added; what stands before it was sent by the client itself and can be made up. 0: no proxy,
   * the address of the connection.
   */
  trustedProxies?: number;
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id, Mcp-Protocol-Version',
};

// A request is a JSON-RPC message or a short list of them: far less than this.
const MAX_BODY_BYTES = 1_000_000;

/** The address of the client: the one that the outermost trusted proxy saw, else that of the connection. */
export function clientOf(forwardedFor: string | null, connection: string | undefined, trustedProxies: number): string {
  const addresses = (forwardedFor ?? '').split(',').map((address) => address.trim()).filter(Boolean);
  const fromProxy = trustedProxies > 0 ? addresses.at(-trustedProxies) ?? addresses[0] : undefined;
  return fromProxy ?? connection ?? 'unknown';
}

export function createMcpFetchHandler(options: McpHandlerOptions = {}) {
  const path = options.path ?? '/mcp';
  const limiter = options.requestsPerMinute === 0 ? null : new RateLimiter(options.requestsPerMinute ?? 60, 60_000);
  const ipHeader = options.clientIpHeader ?? 'x-forwarded-for';
  const trustedProxies = options.trustedProxies ?? 1;
  const error = (status: number, code: number, message: string, headers: Record<string, string> = {}) =>
    withCors(Response.json({ jsonrpc: '2.0', error: { code, message }, id: null }, { status, headers }));

  return async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === '/healthz') return Response.json({ ok: true, name: SERVER_NAME, version: SERVER_VERSION }, { headers: CORS });
    if (url.pathname !== path) return new Response('Not found', { status: 404, headers: CORS });

    // Stateless mode has no server-to-client stream or session to delete.
    if (request.method !== 'POST') return error(405, -32000, 'Method not allowed: use POST', { Allow: 'POST' });

    // The body is read here, to a limit, so that the calls in it can be counted.
    if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return error(413, -32000, `Request too large: ${MAX_BODY_BYTES} bytes at most`);
    const text = await readBody(request, MAX_BODY_BYTES);
    if (text === null) return error(413, -32000, `Request too large: ${MAX_BODY_BYTES} bytes at most`);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return error(400, -32700, 'Parse error: Invalid JSON');
    }

    if (limiter) {
      // Every tool call of a request counts: a list of messages is not one request.
      const messages = Array.isArray(body) ? body : [body];
      const calls = messages.filter((message) => (message as { method?: unknown } | null)?.method === 'tools/call').length;
      const client = clientOf(request.headers.get(ipHeader), (request as { ip?: string }).ip, trustedProxies);
      const wait = limiter.take(client, Date.now(), Math.max(1, calls));
      if (wait > 0) return error(429, -32029, `Rate limit exceeded; retry in ${Math.ceil(wait / 1000)} s`, { 'Retry-After': String(Math.ceil(wait / 1000)) });
    }

    const server = createServer();
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    try {
      await server.connect(transport);
      return withCors(await transport.handleRequest(request, { parsedBody: body }));
    } catch (failure) {
      console.error('MCP request failed', failure);
      return error(500, -32603, 'Internal server error');
    } finally {
      // With JSON responses the reply is complete once handleRequest resolves.
      void transport.close();
      void server.close();
    }
  };
}

/** The body of a request as text; null when it is larger than the limit. It is not read beyond the limit. */
async function readBody(request: Request, maxBytes: number): Promise<string | null> {
  if (!request.body) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
