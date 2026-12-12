#!/usr/bin/env node
// Hosted use: a stateless Streamable HTTP endpoint at /mcp (plus /healthz), meant to run as its
// own container behind Traefik. Users add the URL as a remote/custom connector in their client.

import { serve } from 'srvx/node';
import { config } from './config.ts';
import { createMcpFetchHandler } from './fetchHandler.ts';
import { SERVER_VERSION } from './server.ts';
import { UsageLog } from './util/usageLog.ts';

const port = Number.parseInt(process.env.PORT ?? '3001', 10);
const hostname = process.env.HOST ?? '0.0.0.0';
const requestsPerMinute = Number.parseInt(process.env.GLOBALISE_RATE_LIMIT_PER_MINUTE ?? '60', 10);

const usageLog = config.usageLogUrl ? new UsageLog({ url: config.usageLogUrl, version: SERVER_VERSION }).start() : undefined;
// srvx closes the server on SIGTERM (docker stop); the last calls are sent meanwhile.
if (usageLog) for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void usageLog.flush());

const handler = createMcpFetchHandler({ path: process.env.MCP_PATH ?? '/mcp', requestsPerMinute, usageLog });

const server = serve({ port, hostname, fetch: handler });
await server.ready();
console.log(`Globalise MCP server listening on http://${hostname}:${port}${process.env.MCP_PATH ?? '/mcp'}`);
console.log(usageLog ? `Usage log: sent to ${config.usageLogUrl} once a minute` : 'Usage log: off');
