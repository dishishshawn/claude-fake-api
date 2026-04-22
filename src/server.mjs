import http from 'node:http';
import {
  requestToSDKInput,
  buildNonStreamResponse,
  buildStreamEvents,
  buildDeltaEvent,
  buildFinalEvents,
  formatSSE,
  estimateTokens,
  BadRequestError
} from './translate.mjs';
import { runQuery, SDKAuthError } from './sdk-runner.mjs';

const PREFERRED_PORT = 8787;
let requestCount = 0;

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload)
  });
  res.end(payload);
}

function sendError(res, status, type, message) {
  sendJson(res, status, { type: 'error', error: { type, message } });
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new BadRequestError('Request body must be valid JSON');
  }
}

async function handleMessages(req, res) {
  let body;
  try {
    body = await readBody(req);
  } catch (err) {
    return sendError(res, 400, 'invalid_request_error', err.message);
  }

  let sdkInput;
  try {
    sdkInput = requestToSDKInput(body);
  } catch (err) {
    if (err instanceof BadRequestError) {
      return sendError(res, 400, 'invalid_request_error', err.message);
    }
    throw err;
  }

  const { prompt, model, systemPrompt, maxTokens, stream } = sdkInput;
  requestCount += 1;

  if (stream) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive'
    });

    const { startEvents } = buildStreamEvents({ model, inputPrompt: prompt, systemPrompt, outputText: '' });
    for (const ev of startEvents) res.write(formatSSE(ev));

    let outputText = '';
    try {
      await runQuery({
        prompt,
        model,
        systemPrompt,
        maxTokens,
        onChunk: (delta) => {
          outputText += delta;
          res.write(formatSSE(buildDeltaEvent(delta)));
        }
      });
    } catch (err) {
      const msg = err instanceof SDKAuthError ? err.message : String(err?.message ?? err);
      res.write(
        formatSSE({
          event: 'error',
          data: {
            type: 'error',
            error: { type: err instanceof SDKAuthError ? 'authentication_error' : 'api_error', message: msg }
          }
        })
      );
      return res.end();
    }

    for (const ev of buildFinalEvents(estimateTokens(outputText))) {
      res.write(formatSSE(ev));
    }
    res.end();
    return;
  }

  try {
    const outputText = await runQuery({ prompt, model, systemPrompt, maxTokens });
    const payload = buildNonStreamResponse({ model, inputPrompt: prompt, systemPrompt, outputText });
    return sendJson(res, 200, payload);
  } catch (err) {
    if (err instanceof SDKAuthError) {
      return sendError(res, 401, 'authentication_error', err.message);
    }
    return sendError(res, 500, 'api_error', String(err?.message ?? err));
  }
}

function handleStatus(res, port) {
  sendJson(res, 200, { ok: true, port, requestCount, uptime_s: Math.round(process.uptime()) });
}

export function createServer() {
  return http.createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/v1/messages') {
      try {
        await handleMessages(req, res);
      } catch (err) {
        if (!res.headersSent) sendError(res, 500, 'api_error', String(err?.message ?? err));
        else res.end();
      }
      return;
    }
    if (req.method === 'GET' && req.url === '/__status') {
      return handleStatus(res, req.socket.localPort);
    }
    sendError(res, 404, 'not_found_error', `No route for ${req.method} ${req.url}`);
  });
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve(server.address().port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

async function bindWithFallback(server) {
  try {
    return await listen(server, PREFERRED_PORT);
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err;
    return await listen(server, 0);
  }
}

async function main() {
  const server = createServer();
  const port = await bindWithFallback(server);
  // Print a single JSON line so the parent (cli.mjs) can parse it.
  process.stdout.write(JSON.stringify({ ready: true, port, pid: process.pid }) + '\n');

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('server.mjs')) {
  main().catch((err) => {
    console.error(JSON.stringify({ ready: false, error: String(err?.message ?? err) }));
    process.exit(1);
  });
}
