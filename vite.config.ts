import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function readRequestBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function attachDevStreamMiddleware(
  middlewares: { use: (route: string, fn: (req: IncomingMessage, res: ServerResponse) => void) => void },
): void {
  // Real incremental SSE mock endpoint for M0 diagnostic & Playwright E2E tests
  middlewares.use('/__dev_mock_sse', (req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const delayMs = Math.max(10, Math.min(500, Number(reqUrl.searchParams.get('delayMs') ?? '45') || 45));

    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const segments = [
      '纸页微微卷起，',
      '装订线悄然松开。',
      '「未完」的流式通道已经打通——',
      '每一句叙事都将逐字落下，',
      '不被缓存阻断，也不受既定结局束缚。',
    ];

    let index = 0;
    let closed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        closed = true;
      }
    });

    const timer = setInterval(() => {
      if (closed) {
        clearInterval(timer);
        return;
      }
      if (index < segments.length) {
        const payload = JSON.stringify({
          id: 'unbound-mock-stream',
          choices: [{ delta: { content: segments[index] }, finish_reason: null }],
        });
        res.write(`data: ${payload}\n\n`);
        index += 1;
      } else {
        clearInterval(timer);
        res.write('data: [DONE]\n\n');
        res.end();
      }
    }, delayMs);
  });

  // Same-origin streaming reverse proxy for Windows browser dev preview (bypasses CORS cleanly)
  middlewares.use('/__dev_proxy', async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const target = reqUrl.searchParams.get('target');
      if (!target) {
        res.statusCode = 400;
        res.end('Missing target parameter');
        return;
      }

      let targetUrl: URL;
      try {
        targetUrl = new URL(target);
      } catch {
        res.statusCode = 400;
        res.end('Invalid target URL');
        return;
      }

      if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
        res.statusCode = 400;
        res.end('Only http and https targets are supported');
        return;
      }

      const method = (req.method ?? 'GET').toUpperCase();
      const forwardHeaders = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        const lower = key.toLowerCase();
        if (
          lower === 'host' ||
          lower === 'origin' ||
          lower === 'referer' ||
          lower === 'connection' ||
          lower === 'content-length' ||
          lower === 'accept-encoding'
        ) {
          continue;
        }
        if (Array.isArray(value)) {
          forwardHeaders.set(key, value.join(', '));
        } else if (typeof value === 'string') {
          forwardHeaders.set(key, value);
        }
      }

      const body =
        method === 'GET' || method === 'HEAD' ? undefined : await readRequestBody(req);

      const abortController = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) {
          abortController.abort();
        }
      });

      const upstream = await fetch(targetUrl, {
        method,
        headers: forwardHeaders,
        body: body ? new Uint8Array(body) : undefined,
        redirect: 'manual',
        signal: abortController.signal,
      });

      res.statusCode = upstream.status;
      upstream.headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (lower === 'transfer-encoding' || lower === 'content-encoding' || lower === 'connection') {
          return;
        }
        res.setHeader(key, value);
      });
      res.flushHeaders();

      if (!upstream.body) {
        res.end();
        return;
      }

      const reader = upstream.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          res.write(Buffer.from(value));
        }
      }
      res.end();
    } catch (err) {
      if (!res.headersSent) {
        res.statusCode = 502;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(err instanceof Error ? err.message : 'Proxy stream error');
      } else {
        res.end();
      }
    }
  });
}

function unboundDevStreamPlugin(): Plugin {
  return {
    name: 'unbound-dev-stream-proxy',
    configureServer(server) {
      attachDevStreamMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      attachDevStreamMiddleware(server.middlewares);
    },
  };
}

export default defineConfig({
  plugins: [react(), unboundDevStreamPlugin()],
  build: {
    target: ['es2020', 'chrome89', 'safari16'],
  },
  resolve: {
    alias: {
      '@core': path.resolve(__dirname, 'src/core'),
      '@adapters': path.resolve(__dirname, 'src/adapters'),
      '@ui': path.resolve(__dirname, 'src/ui'),
      '@app': path.resolve(__dirname, 'src/app'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
});
