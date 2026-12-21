/**
 * Android 12 (API 31 / WebView 91) True-Native Emulator E2E Regression Suite.
 *
 * Drives the real installed `app.unbound.story` Debug APK over WebView DevTools CDP
 * while hosting a local OpenAI-compatible HTTP + SSE server reachable from the emulator
 * via `http://10.0.2.2:<port>/v1` (exercising real Java `UnboundBridge` streaming,
 * real `capacitor-sqlite`, real `capacitor-filesystem`, and real `android-keystore`).
 *
 * Usage:
 *   node tests/android-emu/run-android-emu-e2e.mjs --adb <adb.exe> --shots <dir> [--cdp-port 9222]
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

// ---------------------------------------------------------------------------
// CLI Arguments
// ---------------------------------------------------------------------------
function getArg(flag, fallback = '') {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  return fallback;
}

const adbPath = getArg('--adb', 'D:\\DevTools\\android-sdk\\platform-tools\\adb.exe');
const shotsDir = getArg('--shots', path.resolve('tmp-android-emu-shots'));
const cdpPort = Number(getArg('--cdp-port', '9222'));
fs.mkdirSync(shotsDir, { recursive: true });

// ---------------------------------------------------------------------------
// Helpers: Screenshot + Styled EPUB Fixture Generator
// ---------------------------------------------------------------------------
function captureAndroidScreen(filename) {
  const remote = `/sdcard/ub_e2e_${filename}`;
  const local = path.join(shotsDir, filename);
  execFileSync(adbPath, ['shell', 'screencap', '-p', remote], { stdio: 'ignore' });
  execFileSync(adbPath, ['pull', remote, local], { stdio: 'ignore' });
  return local;
}

const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function createStoreZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.from(e.data, 'utf8');
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(0, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);
    localParts.push(lh, name, data);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centralParts.push(ch, name);
    offset += lh.length + name.length + data.length;
  }
  const cd = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, cd, eocd]);
}

function buildStyledChineseEpub() {
  return createStoreZip([
    { name: 'mimetype', data: 'application/epub+zip' },
    {
      name: 'META-INF/container.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    },
    {
      name: 'OEBPS/style.css',
      data: `.cover-box { text-align: center; margin: 1.4em 0 1.2em; padding: 1em; border: 1px solid #c5b6a3; }
h1.chapter-title { text-align: center; font-size: 1.45em; letter-spacing: 0.12em; margin: 1.2em 0 0.8em; }
p.epigraph { text-align: right; font-style: italic; opacity: 0.78; margin: 0 0 1.2em; }
p.body { text-indent: 2em; margin: 0.7em 0; }`,
    },
    {
      name: 'OEBPS/ch1.xhtml',
      data: `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>第一章 雾中来客</title><link rel="stylesheet" type="text/css" href="style.css"/></head><body><div class="cover-box"><strong>未完 Android 12 回归典藏样本</strong><div>WebView 91 原书作者 CSS 校验</div></div><h1 class="chapter-title">第一章 雾中来客</h1><p class="epigraph">—— “雨落青石阶，旧卷未封缄。”</p><p class="body">子时刚过，长街尽头的雾气便贴着石板蔓延开来。提灯人站在廊檐之下，听见远处传来三声迟缓的更鼓。</p><p class="body">桌案上摊着一本未曾署名的旧录，墨迹尚未干透。居中标题、右对齐题记与首行两字缩进，都应当在 Android 12 WebView 91 上原样保留。</p></body></html>`,
    },
    {
      name: 'OEBPS/ch2.xhtml',
      data: `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>第二章 断碑残页</title><link rel="stylesheet" type="text/css" href="style.css"/></head><body><h1 class="chapter-title">第二章 断碑残页</h1><p class="body">第二章无缝衔接到第一卷下方，像一张连成长条的宣纸长卷，下滑即可一路读下去。</p></body></html>`,
    },
    {
      name: 'OEBPS/toc.ncx',
      data: `<?xml version="1.0" encoding="UTF-8"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="emu-e2e-1"/></head><docTitle><text>雾中旧录</text></docTitle><navMap><navPoint id="n1" playOrder="1"><navLabel><text>第一章 雾中来客</text></navLabel><content src="ch1.xhtml"/></navPoint><navPoint id="n2" playOrder="2"><navLabel><text>第二章 断碑残页</text></navLabel><content src="ch2.xhtml"/></navPoint></navMap></ncx>`,
    },
    {
      name: 'OEBPS/content.opf',
      data: `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>雾中旧录</dc:title><dc:creator>测试作者</dc:creator><dc:language>zh</dc:language><dc:identifier id="uid">emu-e2e-1</dc:identifier></metadata><manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="css" href="style.css" media-type="text/css"/><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml"/></manifest><spine toc="ncx"><itemref idref="c1"/><itemref idref="c2"/></spine></package>`,
    },
  ]);
}

// ---------------------------------------------------------------------------
// Local Real HTTP + SSE Server (Reached by Emulator at http://10.0.2.2:<port>)
// ---------------------------------------------------------------------------
function startLocalOpenAIServer() {
  const telemetry = {
    modelsHits: 0,
    modelsAuthHeaders: [],
    chatHits: 0,
    chatAuthHeaders: [],
    imageHits: 0,
    lastImagePrompt: '',
    lastChatPrompt: '',
    abortedStreams: 0,
  };

  // Valid minimal 1x1 PNG (vermilion pixel) for true-native Directory.Data image storage test
  const SAMPLE_PNG_B64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  const server = http.createServer(async (req, res) => {
    const url = req.url || '/';

    if (req.method === 'POST' && url === '/v1/images/generations') {
      telemetry.imageHits += 1;
      const bodyChunks = [];
      for await (const c of req) bodyChunks.push(c);
      try {
        const parsed = JSON.parse(Buffer.concat(bodyChunks).toString('utf8'));
        telemetry.lastImagePrompt = String(parsed.prompt || '');
      } catch {
        telemetry.lastImagePrompt = '';
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ data: [{ b64_json: SAMPLE_PNG_B64 }] }));
      return;
    }

    if (req.method === 'GET' && url === '/v1/models') {
      telemetry.modelsHits += 1;
      telemetry.modelsAuthHeaders.push(req.headers.authorization || '');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          object: 'list',
          data: [
            { id: 'unbound-emu-sse-model', object: 'model' },
            { id: 'unbound-emu-backup-model', object: 'model' },
          ],
        }),
      );
      return;
    }

    if (req.method === 'POST' && url === '/v1/chat/completions') {
      telemetry.chatHits += 1;
      telemetry.chatAuthHeaders.push(req.headers.authorization || '');
      const bodyChunks = [];
      for await (const c of req) bodyChunks.push(c);
      const bodyText = Buffer.concat(bodyChunks).toString('utf8');
      telemetry.lastChatPrompt = bodyText;
      const isAbortTest = bodyText.includes('ABORT_ME_STREAM');
      const isBadMemoryTest = bodyText.includes('TRIGGER_BAD_MEMORY_LEDGER');
      const isMemoryRepairReq = bodyText.includes('故事场记校验器');

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });

      const writeDelta = (content) => {
        if (res.writableEnded || res.destroyed) return;
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-emu',
            object: 'chat.completion.chunk',
            choices: [{ index: 0, delta: { content }, finish_reason: null }],
          })}\n\n`,
        );
      };

      if (isMemoryRepairReq) {
        const repairJson = JSON.stringify([
          {
            kind: 'possession',
            subject: '铜钥匙',
            value: '阿宁',
            evidence: '阿宁从我手里接过了铜钥匙。',
          },
        ]);
        writeDelta(repairJson);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (isBadMemoryTest) {
        for (const piece of ['廊下火光一闪，', '阿宁从我手里接过了铜钥匙。', '\n<UB_MEMORY_V1>\n{malformed_json']) {
          writeDelta(piece);
          await new Promise((r) => setTimeout(r, 70));
        }
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (isAbortTest) {
        let closed = false;
        res.on('close', () => {
          if (!res.writableEnded) {
            closed = true;
            telemetry.abortedStreams += 1;
          }
        });
        for (let i = 1; i <= 25; i++) {
          if (closed) return;
          writeDelta(`慢速流第${i}段……`);
          await new Promise((r) => setTimeout(r, 250));
        }
        if (!closed) {
          res.write('data: [DONE]\n\n');
          res.end();
        }
        return;
      }

      const sandboxCardHtml = [
        '\n```html\n',
        '<div id="emu-card" style="padding:10px;font-family:sans-serif;border:1px solid #c5b6a3;border-radius:8px;background:#faf7f2">',
        '<strong id="iso-status">CHECKING</strong>',
        '<button id="emu-var-btn" style="margin-left:8px;padding:4px 10px">写入沙盒变量</button>',
        '</div>',
        '<script>',
        'let isolated = true;',
        'try { void window.parent.document.title; isolated = false; } catch {}',
        'try { void window.localStorage.length; isolated = false; } catch {}',
        'document.getElementById("iso-status").textContent = isolated ? "EMU_ISOLATED_OK" : "BREACH";',
        'if (isolated && window.UnboundCardBridge && window.UnboundCardBridge.getVar("emu_card_ping") !== "ok_api31") {',
        '  window.UnboundCardBridge.setVar("emu_card_ping", "ok_api31");',
        '}',
        'document.getElementById("emu-var-btn").addEventListener("click", () => {',
        '  window.UnboundCardBridge.setVar("emu_card_ping", "clicked_api31");',
        '});',
        '</script>\n',
        '```\n',
      ].join('');

      const chunks = [
        '【原生 Android SSE 实测】',
        '雨丝顺着青瓦滑落，',
        '廊下孤灯在夜风中微微摇曳。',
        '这行文字正经由 Java UnboundBridge 逐块推送至 WebView 91。',
        sandboxCardHtml,
      ];

      for (const piece of chunks) {
        writeDelta(piece);
        await new Promise((r) => setTimeout(r, 90));
      }
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: `Not found: ${req.method} ${url}` }));
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '0.0.0.0', () => {
      const addr = server.address();
      resolve({ server, port: addr.port, telemetry });
    });
  });
}

// ---------------------------------------------------------------------------
// Minimal Raw CDP Client (Works reliably on Android 12 Chromium 91 WebView)
// ---------------------------------------------------------------------------
async function connectWebViewCdp(port) {
  let target = null;
  for (let i = 0; i < 20; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find((t) => (t.url || '').includes('localhost')) || list[0];
      if (target?.webSocketDebuggerUrl) break;
    } catch {
      // retry while WebView socket warms up
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  if (!target?.webSocketDebuggerUrl) {
    throw new Error(`No Android WebView DevTools target on http://127.0.0.1:${port}`);
  }

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });

  let seq = 1;
  const inflight = new Map();
  const runtimeErrors = [];

  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Runtime.exceptionThrown') {
      const text =
        msg.params?.exceptionDetails?.exception?.description ||
        msg.params?.exceptionDetails?.text ||
        'Unknown runtime exception';
      runtimeErrors.push(text);
    }
    if (msg.id && inflight.has(msg.id)) {
      const { res, rej } = inflight.get(msg.id);
      inflight.delete(msg.id);
      if (msg.error) rej(new Error(JSON.stringify(msg.error)));
      else res(msg.result);
    }
  };

  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const id = seq++;
      inflight.set(id, { res, rej });
      ws.send(JSON.stringify({ id, method, params }));
    });

  await send('Runtime.enable');

  const evalJs = async (expression) => {
    const result = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      const detail =
        result.exceptionDetails.exception?.description ||
        result.exceptionDetails.text ||
        JSON.stringify(result.exceptionDetails);
      throw new Error(`CDP Runtime.evaluate exception: ${detail}`);
    }
    return result.result?.value;
  };

  return { ws, evalJs, runtimeErrors, target };
}

// Shared DOM utility injected once into the WebView page for clean React 19 interactions
const DOM_HELPERS = `
window.__ubE2e = {
  sleep(ms) { return new Promise((r) => setTimeout(r, ms)); },
  async waitFor(fn, timeoutMs = 15000, label = 'condition') {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const v = fn();
      if (v) return v;
      await this.sleep(150);
    }
    throw new Error('Timeout waiting for ' + label);
  },
  setReactValue(el, value) {
    if (!el) throw new Error('Element not found for setReactValue');
    const proto = el.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  },
  clickTab(name) {
    const tab = Array.from(document.querySelectorAll('[role="tab"], .ub-tab'))
      .find((el) => el.textContent?.trim() === name);
    if (!tab) throw new Error('Tab not found: ' + name);
    tab.click();
  },
  clickButtonByText(text) {
    const btn = Array.from(document.querySelectorAll('button'))
      .find((b) => !b.disabled && b.textContent?.trim() === text);
    if (!btn) throw new Error('Enabled button not found: ' + text);
    btn.click();
  },
  isOpaqueColor(cssColor) {
    if (!cssColor || cssColor === 'transparent') return false;
    const m = cssColor.match(/rgba?\\(([^)]+)\\)/);
    if (!m) return false;
    const parts = m[1].split(',').map((s) => Number(s.trim()));
    if (parts.length === 4) return parts[3] >= 0.99;
    return parts.length === 3;
  }
};
`;

// ---------------------------------------------------------------------------
// Main Test Runner
// ---------------------------------------------------------------------------
const results = [];
async function runCase(name, fn) {
  const start = Date.now();
  try {
    const detail = await fn();
    const ms = Date.now() - start;
    results.push({ name, status: 'PASS', ms, detail });
    console.log(`  [PASS] ${name} (${ms}ms) ${detail ? '— ' + detail : ''}`);
  } catch (err) {
    const ms = Date.now() - start;
    const message = err instanceof Error ? err.message : String(err);
    results.push({ name, status: 'FAIL', ms, error: message });
    console.error(`  [FAIL] ${name} (${ms}ms) — ${message}`);
    throw err;
  }
}

async function main() {
  const { server, port, telemetry } = await startLocalOpenAIServer();
  const lanBaseUrl = `http://10.0.2.2:${port}/v1`;
  console.log(`Local OpenAI SSE test server listening on 0.0.0.0:${port} (emulator URL: ${lanBaseUrl})`);

  const cdp = await connectWebViewCdp(cdpPort);
  console.log(`Connected to Android WebView: ${cdp.target.url}`);

  try {
    // Wait for initial navigation to https://localhost/ and #root DOM before injecting helpers
    for (let i = 0; i < 40; i++) {
      const ready = await cdp.evalJs(
        `location.href.startsWith('https://localhost') && !!document.getElementById('root') && document.readyState !== 'loading'`,
      );
      if (ready) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    await cdp.evalJs(DOM_HELPERS);

    // -----------------------------------------------------------------------
    // Case 1: Native Storage + Filesystem + AndroidKeyStore + WebView 91 Polyfills
    // -----------------------------------------------------------------------
    await runCase('1. Native SQLite + Filesystem + AndroidKeyStore & WebView 91 Polyfills', async () => {
      // Wait for ES module bundle + polyfills + native SQLite init + React app shell to mount
      const envInfo = await cdp.evalJs(`(async () => {
        try {
          await window.__ubE2e.waitFor(
            () => document.querySelector('.ub-tabbar') && typeof Object.groupBy === 'function',
            20000,
            'Unbound app shell mount & polyfills',
          );
        } catch (err) {
          throw new Error(
            err.message +
              ' [href=' + location.href +
              ', readyState=' + document.readyState +
              ', hasGroupBy=' + (typeof Object.groupBy) +
              ', body=' + (document.body?.innerText || '').slice(0, 180) + ']'
          );
        }
        return {
          ua: navigator.userAgent,
          hasGroupBy: typeof Object.groupBy === 'function',
          hasMapGroupBy: typeof Map.groupBy === 'function',
          hasArrayAt: typeof Array.prototype.at === 'function',
          hasPromiseWithResolvers: typeof Promise.withResolvers === 'function',
        };
      })()`);

      assert.match(envInfo.ua, /Android 12/i, `Expected Android 12 WebView UA, got ${envInfo.ua}`);
      assert.equal(envInfo.hasGroupBy, true, 'Object.groupBy polyfill missing');
      assert.equal(envInfo.hasMapGroupBy, true, 'Map.groupBy polyfill missing');
      assert.equal(envInfo.hasArrayAt, true, 'Array.prototype.at missing');
      assert.equal(envInfo.hasPromiseWithResolvers, true, 'Promise.withResolvers missing');

      // Open Settings & execute native Storage/Files/Vault self-test
      const probeText = await cdp.evalJs(`(async () => {
        window.__ubE2e.clickTab('设置');
        const btn = await window.__ubE2e.waitFor(
          () => document.querySelector('[data-testid="btn-run-storage-probe"]'),
          8000,
          'storage probe button',
        );
        btn.scrollIntoView({ block: 'center' });
        btn.click();
        await window.__ubE2e.waitFor(() => {
          const el = document.querySelector('[data-testid="storage-probe-result"]');
          return el && el.textContent && el.textContent.includes('全部通过');
        }, 10000, 'storage probe pass');
        return document.querySelector('[data-testid="storage-probe-result"]').textContent.trim();
      })()`);

      assert.match(probeText, /capacitor-sqlite/, `Expected capacitor-sqlite backend, got: ${probeText}`);
      assert.match(probeText, /capacitor-filesystem/, `Expected capacitor-filesystem backend, got: ${probeText}`);
      assert.match(probeText, /android-keystore/, `Expected android-keystore backend, got: ${probeText}`);
      return `WebView=${envInfo.ua.match(/Chrome\/[\d.]+/)?.[0] || 'unknown'}, ${probeText}`;
    });

    // -----------------------------------------------------------------------
    // Case 2: Mobile Viewport Dock Pinning + Tall Scroll + Solid Opacity
    // -----------------------------------------------------------------------
    await runCase('2. Mobile Bottom Dock Pinning, Opaque Surfaces & Tall Page Scrolling', async () => {
      const layout = await cdp.evalJs(`(async () => {
        window.__ubE2e.clickTab('设置');
        await window.__ubE2e.sleep(250);
        const main = document.querySelector('.ub-main');
        const tabbar = document.querySelector('.ub-tabbar');
        const tabRect = tabbar.getBoundingClientRect();
        const dockBg = getComputedStyle(tabbar).backgroundColor;
        const canScrollSettings = main.scrollHeight > main.clientHeight + 20;
        main.scrollTop = main.scrollHeight;
        await window.__ubE2e.sleep(150);
        const scrolledSettings = main.scrollTop;

        window.__ubE2e.clickTab('工坊');
        await window.__ubE2e.sleep(250);
        const tavernScrollable = main.scrollHeight > main.clientHeight;
        const tabRectTavern = tabbar.getBoundingClientRect();

        return {
          innerHeight: window.innerHeight,
          dockBottom: Math.round(tabRect.bottom),
          dockBottomTavern: Math.round(tabRectTavern.bottom),
          dockOpaque: window.__ubE2e.isOpaqueColor(dockBg),
          dockBg,
          canScrollSettings,
          scrolledSettings: Math.round(scrolledSettings),
          tavernScrollable,
        };
      })()`);

      assert.equal(layout.dockOpaque, true, `Bottom dock should be opaque, got ${layout.dockBg}`);
      assert.ok(
        Math.abs(layout.dockBottom - layout.innerHeight) <= 3,
        `Bottom dock floating! bottom=${layout.dockBottom}, innerHeight=${layout.innerHeight}`,
      );
      assert.ok(
        Math.abs(layout.dockBottomTavern - layout.innerHeight) <= 3,
        `Bottom dock shifted on Tavern! bottom=${layout.dockBottomTavern}, innerHeight=${layout.innerHeight}`,
      );
      assert.equal(layout.canScrollSettings, true, 'Settings view should be scrollable');
      assert.ok(layout.scrolledSettings > 50, `Settings failed to scroll: scrollTop=${layout.scrolledSettings}`);
      return `dockBottom=${layout.dockBottom}/${layout.innerHeight}, settingsScrollTop=${layout.scrolledSettings}`;
    });

    // -----------------------------------------------------------------------
    // Case 3: Styled EPUB & TXT Reader on Android 12 WebView 91 + Opaque HUD + Canon Handoff
    // -----------------------------------------------------------------------
    await runCase('3. Styled EPUB Author CSS, Clean Reading Mode, Opaque HUD & Canon Handoff', async () => {
      const epubB64 = buildStyledChineseEpub().toString('base64');
      const txtB64 = Buffer.from(
        '第一章 青石长街\n\n夜雨潇潇，灯火微明。\n\n第二章 墨卷重开\n\n纸页翻动，风声渐急。',
        'utf8',
      ).toString('base64');

      await cdp.evalJs(`(async () => {
        window.__ubE2e.clickTab('书架');
        const input = await window.__ubE2e.waitFor(
          () => document.querySelector('input[type="file"][accept*=".epub"]'),
          8000,
          'book file input',
        );
        const toFile = (b64, name, type) => {
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          return new File([bytes], name, { type });
        };
        const dt = new DataTransfer();
        dt.items.add(toFile(${JSON.stringify(epubB64)}, '雾中旧录.epub', 'application/epub+zip'));
        dt.items.add(toFile(${JSON.stringify(txtB64)}, '青石夜录.txt', 'text/plain'));
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await window.__ubE2e.waitFor(
          () => {
            const cards = Array.from(document.querySelectorAll('[data-testid="book-card"]'));
            const texts = cards.map((c) => c.textContent || '');
            return texts.some((t) => t.includes('雾中旧录')) && texts.some((t) => t.includes('青石夜录'));
          },
          15000,
          'imported EPUB and TXT book cards on bookshelf',
        );
        await window.__ubE2e.sleep(300);
      })()`);

      captureAndroidScreen('01-bookshelf-books.png');

      // Open the EPUB book specifically (using data-testid="book-card") & verify author CSS on Chromium 91
      const epubMetrics = await cdp.evalJs(`(async () => {
        const cards = Array.from(document.querySelectorAll('[data-testid="book-card"]'));
        const epubCard = cards.find((el) => el.textContent?.includes('雾中旧录'));
        if (!epubCard) throw new Error('EPUB book-card 雾中旧录 not found');
        const readBtn = epubCard.querySelector('[data-testid="btn-open-book"]');
        if (!readBtn) throw new Error('EPUB btn-open-book not found');
        readBtn.click();

        const iframe = await window.__ubE2e.waitFor(() => {
          const f = document.querySelector('[data-testid="epub-section-frame-0"]');
          return f && f.contentDocument?.querySelector('h1.chapter-title') ? f : null;
        }, 20000, 'EPUB section 0 iframe');
        await window.__ubE2e.sleep(1000);

        const doc = iframe.contentDocument;
        const h1 = doc.querySelector('h1.chapter-title');
        const epigraph = doc.querySelector('p.epigraph');
        const bodyP = doc.querySelector('p.body');
        const hudTop = document.querySelector('.ub-reader-hud-top');
        const footer = document.querySelector('[data-testid="reader-footer-bar"]');
        return {
          iframeHeight: Math.round(iframe.getBoundingClientRect().height),
          h1Align: getComputedStyle(h1).textAlign,
          epigraphAlign: getComputedStyle(epigraph).textAlign,
          bodyIndentPx: parseFloat(getComputedStyle(bodyP).textIndent),
          hudHiddenInitially: hudTop ? hudTop.classList.contains('is-hidden') : true,
          footerBg: footer ? getComputedStyle(footer).backgroundColor : null,
          footerOpaque: footer ? window.__ubE2e.isOpaqueColor(getComputedStyle(footer).backgroundColor) : false,
        };
      })()`);

      assert.equal(epubMetrics.h1Align, 'center', `EPUB h1 must be centered, got ${epubMetrics.h1Align}`);
      assert.equal(epubMetrics.epigraphAlign, 'right', `EPUB epigraph must be right-aligned, got ${epubMetrics.epigraphAlign}`);
      assert.ok(epubMetrics.bodyIndentPx >= 24, `EPUB paragraph indent lost: ${epubMetrics.bodyIndentPx}px`);
      assert.equal(epubMetrics.hudHiddenInitially, true, 'Reader HUD must be hidden initially for clean reading');
      assert.equal(epubMetrics.footerOpaque, true, `Reader footer bar must be opaque, got ${epubMetrics.footerBg}`);

      captureAndroidScreen('02-epub-clean.png');

      // Toggle Reader HUD & assert 100% opaque top & bottom bars (zero color-mix IACVT collapse!)
      const hudCheck = await cdp.evalJs(`(async () => {
        const menuBtn = document.querySelector('[data-testid="btn-toggle-reader-hud"]');
        if (!menuBtn) throw new Error('btn-toggle-reader-hud not found');
        menuBtn.click();
        await window.__ubE2e.sleep(450);
        const top = document.querySelector('.ub-reader-hud-top');
        const bottom = document.querySelector('.ub-reader-hud-bottom');
        const topBg = top ? getComputedStyle(top).backgroundColor : null;
        const bottomBg = bottom ? getComputedStyle(bottom).backgroundColor : null;
        return {
          topVisible: Boolean(top && !top.classList.contains('is-hidden')),
          bottomVisible: Boolean(bottom && !bottom.classList.contains('is-hidden')),
          topBg,
          bottomBg,
          topOpaque: window.__ubE2e.isOpaqueColor(topBg),
          bottomOpaque: window.__ubE2e.isOpaqueColor(bottomBg),
        };
      })()`);

      assert.equal(hudCheck.topVisible, true, 'Top reader HUD did not appear');
      assert.equal(hudCheck.bottomVisible, true, 'Bottom reader HUD did not appear');
      assert.equal(hudCheck.topOpaque, true, `Top HUD collapsed to transparent: ${hudCheck.topBg}`);
      assert.equal(hudCheck.bottomOpaque, true, `Bottom HUD collapsed to transparent: ${hudCheck.bottomBg}`);

      captureAndroidScreen('03-epub-hud.png');

      // Tap "从此处入戏" -> verify canon handoff into Theater
      const handoffOk = await cdp.evalJs(`(async () => {
        window.__ubE2e.clickButtonByText('从此处入戏');
        await window.__ubE2e.waitFor(
          () => document.querySelector('[data-testid="input-theater-action"]'),
          8000,
          'theater composer after canon handoff',
        );
        return document.body.innerText.includes('雾中旧录');
      })()`);
      assert.equal(handoffOk, true, 'Theater did not display canon handoff title 雾中旧录');
      return `h1=center, epigraph=right, indent=${epubMetrics.bodyIndentPx}px, HUD=${hudCheck.topBg}`;
    });

    // -----------------------------------------------------------------------
    // Case 4: Unconfigured Draft + Real Java UnboundBridge LAN HTTP SSE + KeyStore + Sandbox Card + Abort
    // -----------------------------------------------------------------------
    await runCase('4. Real Java UnboundBridge LAN HTTP SSE, KeyStore Auth, Sandboxed Card & Stream Abort', async () => {
      // 4a. Unconfigured Theater allows typing draft + safely appending suggestion chip without leaving Theater
      const draftCheck = await cdp.evalJs(`(async () => {
        const input = document.querySelector('[data-testid="input-theater-action"]');
        window.__ubE2e.setReactValue(input, '先试探门外动静');
        await window.__ubE2e.sleep(150);
        const chip = document.querySelector('[data-testid="action-suggestion-chip"]');
        if (chip) chip.click();
        await window.__ubE2e.sleep(200);
        const val = document.querySelector('[data-testid="input-theater-action"]').value;
        const stillInTheater = Boolean(document.querySelector('[data-testid="btn-configure-model-inline"]'));
        return { val, stillInTheater };
      })()`);
      assert.equal(draftCheck.stillInTheater, true, 'Draft editing should not auto-redirect to Settings');
      assert.ok(draftCheck.val.includes('先试探门外动静'), `Draft was overwritten: ${draftCheck.val}`);

      // 4b. Configure LAN HTTP endpoint (http://10.0.2.2:<port>/v1) + KeyStore API Key + fetch /models via real Java UnboundBridge
      const routeResult = await cdp.evalJs(`(async () => {
        window.__ubE2e.clickTab('设置');
        const urlInput = await window.__ubE2e.waitFor(
          () => document.querySelector('[data-testid="input-endpoint-url"]'),
          8000,
          'endpoint url input',
        );
        window.__ubE2e.setReactValue(urlInput, ${JSON.stringify(lanBaseUrl)});
        await window.__ubE2e.sleep(250);

        const approveBox = await window.__ubE2e.waitFor(
          () => document.querySelector('[data-testid="checkbox-approve-cleartext"]'),
          5000,
          'cleartext approval checkbox',
        );
        const fetchBtnBefore = Array.from(document.querySelectorAll('button'))
          .find((b) => b.textContent?.includes('拉取 /models'));
        const blockedBeforeApproval = Boolean(fetchBtnBefore && fetchBtnBefore.disabled);

        approveBox.click();
        await window.__ubE2e.sleep(150);

        const keyInput = document.querySelector('input[type="password"]');
        window.__ubE2e.setReactValue(keyInput, 'sk-android12-keystore-e2e');
        await window.__ubE2e.sleep(150);

        window.__ubE2e.clickButtonByText('拉取 /models 列表');
        await window.__ubE2e.waitFor(
          () => document.body.innerText.includes('成功拉取 2 个模型'),
          12000,
          'models fetch success',
        );

        const saveBtn = document.querySelector('[data-testid="btn-save-route"]');
        saveBtn.click();
        await window.__ubE2e.waitFor(
          () => document.querySelector('[data-testid="model-route-item"]'),
          8000,
          'saved model route item',
        );

        return {
          blockedBeforeApproval,
          modelValue: document.querySelector('[data-testid="input-model-name"]')?.value,
          routeText: document.querySelector('[data-testid="model-route-item"]')?.textContent?.trim(),
        };
      })()`);

      assert.equal(routeResult.blockedBeforeApproval, true, 'Cleartext HTTP must require explicit approval before fetch');
      assert.equal(
        routeResult.modelValue,
        'unbound-emu-backup-model',
        `Expected alphabetically first fetched model, got ${routeResult.modelValue}`,
      );
      assert.ok(telemetry.modelsHits >= 1, 'Host /v1/models was not hit by Android Java UnboundBridge');
      assert.equal(
        telemetry.modelsAuthHeaders[0],
        'Bearer sk-android12-keystore-e2e',
        `Unexpected /models Authorization header: ${telemetry.modelsAuthHeaders[0]}`,
      );

      // 4c. Return to Theater, send real prompt -> stream live SSE over Java UnboundBridge -> verify sandboxed HTML card isolation + bridge variable sync!
      const sseCheck = await cdp.evalJs(`(async () => {
        window.__ubE2e.clickTab('剧场');
        const composer = await window.__ubE2e.waitFor(
          () => document.querySelector('[data-testid="input-theater-action"]'),
          8000,
          'theater composer',
        );
        window.__ubE2e.setReactValue(composer, '推开木门，查看屋中动静');
        await window.__ubE2e.sleep(150);
        const sendBtn = await window.__ubE2e.waitFor(
          () => {
            const b = document.querySelector('[data-testid="btn-send-action"]');
            return b && !b.disabled ? b : null;
          },
          5000,
          'send button',
        );
        sendBtn.click();

        await window.__ubE2e.waitFor(
          () =>
            document.body.innerText.includes('这行文字正经由 Java UnboundBridge 逐块推送至 WebView 91') &&
            !document.querySelector('[data-testid="btn-abort-stream"]'),
          15000,
          'SSE streaming completion',
        );

        const cardIframe = await window.__ubE2e.waitFor(
          () => document.querySelector('iframe[sandbox="allow-scripts"]'),
          8000,
          'sandboxed HTML card iframe',
        );
        const sandboxAttr = cardIframe.getAttribute('sandbox');

        // Confirm host cannot synchronously read cross-origin opaque iframe DOM (proves no allow-same-origin)
        let hostBlockedFromCardDom = false;
        try {
          void cardIframe.contentDocument?.body?.innerHTML;
          hostBlockedFromCardDom = cardIframe.contentDocument === null;
        } catch {
          hostBlockedFromCardDom = true;
        }

        // Open Theater drawer to confirm whitelisted UnboundCardBridge postMessage wrote session var
        window.__ubE2e.clickButtonByText('剧场台');
        const varPill = await window.__ubE2e.waitFor(
          () => Array.from(document.querySelectorAll('[data-testid="session-var-pill"]'))
            .find((el) => el.textContent?.includes('emu_card_ping=ok_api31')),
          8000,
          'sandbox bridge variable pill emu_card_ping=ok_api31',
        );
        const varText = varPill.textContent.trim();
        // Close drawer before taking screenshot of Theater stage + card
        const backdrop = document.querySelector('[data-testid="theater-drawer"]');
        if (backdrop) backdrop.click();
        await window.__ubE2e.sleep(300);

        return { sandboxAttr, hostBlockedFromCardDom, varText };
      })()`);

      assert.equal(sseCheck.sandboxAttr, 'allow-scripts', `Sandbox iframe attribute must be allow-scripts only, got ${sseCheck.sandboxAttr}`);
      assert.equal(sseCheck.hostBlockedFromCardDom, true, 'Sandboxed iframe must have opaque origin (no allow-same-origin)');
      assert.equal(sseCheck.varText, 'emu_card_ping=ok_api31', `Unexpected sandbox bridge var: ${sseCheck.varText}`);
      assert.ok(telemetry.chatHits >= 1, 'Host /v1/chat/completions was not hit');
      assert.equal(
        telemetry.chatAuthHeaders[0],
        'Bearer sk-android12-keystore-e2e',
        `KeyStore secret did not round-trip to chat Authorization header: ${telemetry.chatAuthHeaders[0]}`,
      );

      captureAndroidScreen('04-theater-native-sse.png');

      // 4d. Test mid-stream Abort via real native Java UnboundBridge cancel
      const abortCheck = await cdp.evalJs(`(async () => {
        const composer = document.querySelector('[data-testid="input-theater-action"]');
        window.__ubE2e.setReactValue(composer, 'ABORT_ME_STREAM');
        await window.__ubE2e.sleep(150);
        document.querySelector('[data-testid="btn-send-action"]').click();

        const abortBtn = await window.__ubE2e.waitFor(
          () => document.querySelector('[data-testid="btn-abort-stream"]'),
          8000,
          'abort button during slow stream',
        );
        await window.__ubE2e.waitFor(
          () => document.body.innerText.includes('慢速流第1段'),
          8000,
          'first chunk of slow stream',
        );
        abortBtn.click();
        await window.__ubE2e.waitFor(
          () => !document.querySelector('[data-testid="btn-abort-stream"]'),
          8000,
          'stream stopped after abort',
        );
        await window.__ubE2e.sleep(300);
        return {
          preservedPreviousTurn: document.body.innerText.includes('【原生 Android SSE 实测】'),
          noFinalChunk25: !document.body.innerText.includes('慢速流第25段'),
        };
      })()`);

      assert.equal(abortCheck.preservedPreviousTurn, true, 'Aborting stream damaged previous saved turns');
      assert.equal(abortCheck.noFinalChunk25, true, 'Stream did not stop after clicking 中止');

      return `modelsHits=${telemetry.modelsHits}, chatHits=${telemetry.chatHits}, authKeyStore=OK, sandbox=allow-scripts, abort=OK`;
    });

    // -----------------------------------------------------------------------
    // Case 5: Slice 2 — Lossless Memory Failure + Explicit Repair Preview + Non-Destructive Branch Fork
    // -----------------------------------------------------------------------
    await runCase('5. Slice 2: Lossless Memory Pending, Explicit Repair Preview & Local Branch Fork', async () => {
      // 5a. Send prompt that triggers malformed <UB_MEMORY_V1> tail -> prose must survive & stay hidden from marker
      const pendingCheck = await cdp.evalJs(`(async () => {
        const composer = document.querySelector('[data-testid="input-theater-action"]');
        window.__ubE2e.setReactValue(composer, 'TRIGGER_BAD_MEMORY_LEDGER');
        await window.__ubE2e.sleep(150);
        document.querySelector('[data-testid="btn-send-action"]').click();
        await window.__ubE2e.waitFor(
          () =>
            document.body.innerText.includes('阿宁从我手里接过了铜钥匙。') &&
            !document.querySelector('[data-testid="btn-abort-stream"]'),
          15000,
          'Slice 2 bad-memory turn completion',
        );
        await window.__ubE2e.sleep(300);
        const stageText = document.querySelector('[data-testid="theater-stage"]')?.innerText || '';

        window.__ubE2e.clickButtonByText('剧场台');
        const pendingItem = await window.__ubE2e.waitFor(
          () => document.querySelector('[data-testid="memory-pending-item"]'),
          8000,
          'memory pending item',
        );
        return {
          markerLeaked: stageText.includes('<UB_MEMORY_V1>'),
          pendingText: pendingItem.textContent.trim(),
        };
      })()`);

      assert.equal(pendingCheck.markerLeaked, false, 'Raw <UB_MEMORY_V1> protocol marker leaked into visible prose');
      assert.match(pendingCheck.pendingText, /待补记/, `Expected pending memory item, got: ${pendingCheck.pendingText}`);

      // 5b. Click Preview Repair -> must NOT call server yet -> click Confirm -> repairs pending to 铜钥匙 → 阿宁
      const chatHitsBeforePreview = telemetry.chatHits;
      const previewInfo = await cdp.evalJs(`(async () => {
        const prevBtn = document.querySelector('[data-testid="btn-preview-memory-repair"]');
        prevBtn.scrollIntoView({ block: 'center' });
        prevBtn.click();
        const box = await window.__ubE2e.waitFor(
          () => document.querySelector('[data-testid="memory-repair-preview"]'),
          5000,
          'memory repair preview box',
        );
        return box.textContent.trim();
      })()`);
      assert.equal(telemetry.chatHits, chatHitsBeforePreview, 'Previewing memory repair must NOT send network request');
      assert.ok(previewInfo.includes('10.0.2.2'), `Repair preview missing endpoint URL: ${previewInfo}`);

      const repairedFact = await cdp.evalJs(`(async () => {
        const confirmBtn = document.querySelector('[data-testid="btn-confirm-memory-repair"]');
        confirmBtn.scrollIntoView({ block: 'center' });
        confirmBtn.click();
        const factEl = await window.__ubE2e.waitFor(
          () => {
            if (document.querySelectorAll('[data-testid="memory-pending-item"]').length !== 0) return null;
            return Array.from(document.querySelectorAll('[data-testid="memory-fact-item"]'))
              .find((el) => el.textContent?.includes('铜钥匙') && el.textContent?.includes('阿宁'));
          },
          12000,
          'pending cleared & repaired memory fact 铜钥匙 -> 阿宁',
        );
        const remainingPending = document.querySelectorAll('[data-testid="memory-pending-item"]').length;
        // Close drawer
        const backdrop = document.querySelector('[data-testid="theater-drawer"]');
        if (backdrop) backdrop.click();
        await window.__ubE2e.sleep(250);
        return { factText: factEl.textContent.trim(), remainingPending };
      })()`);
      assert.equal(repairedFact.remainingPending, 0, 'Pending item did not close after verified repair');
      assert.ok(repairedFact.factText.includes('铜钥匙'), `Unexpected fact text: ${repairedFact.factText}`);

      // 5c. Non-destructive local branch fork (ZERO model calls) & verify 2-node branch tree
      const chatHitsBeforeFork = telemetry.chatHits;
      const forkInfo = await cdp.evalJs(`(async () => {
        const forkBtns = document.querySelectorAll('[data-testid="btn-fork-turn"]');
        if (forkBtns.length === 0) throw new Error('No btn-fork-turn found');
        forkBtns[forkBtns.length - 1].click();
        await window.__ubE2e.sleep(400);
        window.__ubE2e.clickButtonByText('剧场台');
        await window.__ubE2e.waitFor(
          () => document.querySelectorAll('[data-testid="branch-tree-node"]').length >= 2,
          8000,
          '2 branch tree nodes after fork',
        );
        const nodes = Array.from(document.querySelectorAll('[data-testid="branch-tree-node"]'))
          .map((n) => n.textContent.trim());
        const factCountInChild = document.querySelectorAll('[data-testid="memory-fact-item"]').length;
        return { nodes, factCountInChild };
      })()`);
      assert.equal(telemetry.chatHits, chatHitsBeforeFork, 'Local branch fork must NOT call any model');
      assert.ok(forkInfo.nodes.length >= 2, `Expected >= 2 branch tree nodes, got ${forkInfo.nodes.length}`);
      assert.ok(forkInfo.factCountInChild >= 1, 'Child branch did not inherit memory facts up to fork point');

      captureAndroidScreen('05-slice2-branch-memory.png');

      return `pending->repaired(铜钥匙→阿宁), branchTree=${forkInfo.nodes.length} nodes, zeroModelFork=OK`;
    });

    // -----------------------------------------------------------------------
    // Case 6: Slices 3/4/5 — Locked Cast Dossier, Inline Fate Dice, Zero-OOC Native Cinema Shot & YueJing Package Import
    // -----------------------------------------------------------------------
    await runCase('6. Slices 3/4/5: Cast Lock, Inline Fate Dice, Native Cinema Shot & YueJing Open Import', async () => {
      // Currently drawer is open from Case 5c on the child branch -> enable Fate Dice & add locked Cast Dossier
      const slice34Check = await cdp.evalJs(`(async () => {
        const fateToggle = document.querySelector('[data-testid="toggle-fate-dice"] input[type="checkbox"]');
        if (!fateToggle) throw new Error('toggle-fate-dice checkbox not found');
        fateToggle.scrollIntoView({ block: 'center' });
        if (!fateToggle.checked) fateToggle.click();
        await window.__ubE2e.sleep(150);

        const nameInput = document.querySelector('[data-testid="input-cast-name"]');
        const hairInput = document.querySelector('[data-testid="input-cast-hair"]');
        const outfitInput = document.querySelector('[data-testid="input-cast-outfit"]');
        nameInput.scrollIntoView({ block: 'center' });
        window.__ubE2e.setReactValue(nameInput, '沈青崖');
        window.__ubE2e.setReactValue(hairInput, '乌黑高马尾');
        window.__ubE2e.setReactValue(outfitInput, '藏青粗布长衫');
        await window.__ubE2e.sleep(150);
        document.querySelector('[data-testid="btn-add-cast"]').click();

        await window.__ubE2e.waitFor(
          () => document.querySelector('[data-testid="cast-dossier-item"]')?.textContent?.includes('沈青崖'),
          8000,
          'cast dossier 沈青崖 added',
        );

        // Close drawer & send a non-trivial action -> verifies single-request inline Fate Dice + Cast Lock
        const backdrop = document.querySelector('[data-testid="theater-drawer"]');
        if (backdrop) backdrop.click();
        await window.__ubE2e.sleep(250);

        const composer = document.querySelector('[data-testid="input-theater-action"]');
        window.__ubE2e.setReactValue(composer, '冒雨冲向渡口拦截乌篷船');
        await window.__ubE2e.sleep(150);
        document.querySelector('[data-testid="btn-send-action"]').click();

        const fateBadge = await window.__ubE2e.waitFor(
          () =>
            !document.querySelector('[data-testid="btn-abort-stream"]')
              ? document.querySelector('[data-testid="fate-outcome-badge"]')
              : null,
          15000,
          'fate outcome badge after turn',
        );

        // Trigger Zero-OOC Film Director Shot -> real Java UnboundBridge POST /v1/images/generations -> Directory.Data
        const shotBtns = document.querySelectorAll('[data-testid="btn-direct-shot"]');
        if (shotBtns.length === 0) throw new Error('btn-direct-shot not found');
        shotBtns[shotBtns.length - 1].click();

        const shotFig = await window.__ubE2e.waitFor(
          () => document.querySelector('[data-testid="turn-cinema-shot"] img'),
          15000,
          'inline turn-cinema-shot image',
        );
        return {
          fateBadgeText: fateBadge.textContent.trim(),
          shotImgSrcPrefix: (shotFig.getAttribute('src') || '').slice(0, 22),
        };
      })()`);

      assert.ok(slice34Check.fateBadgeText.length > 2, 'Fate outcome badge empty');
      assert.ok(telemetry.lastChatPrompt.includes('藏青粗布长衫'), 'Locked cast outfit missing from chat prompt');
      assert.ok(telemetry.lastChatPrompt.includes('命运因果单次合并判定'), 'Inline fate dice guidance missing from chat prompt');
      assert.ok(telemetry.imageHits >= 1, 'Host /v1/images/generations was not called by Java UnboundBridge');
      assert.ok(telemetry.lastImagePrompt.includes('沈青崖') && telemetry.lastImagePrompt.includes('藏青粗布长衫'), 'Director image prompt missing locked cast appearance/outfit');
      assert.ok(slice34Check.shotImgSrcPrefix.startsWith('data:image/'), `Unexpected shot image src: ${slice34Check.shotImgSrcPrefix}`);

      captureAndroidScreen('06-slice34-cinema-fate.png');

      // Slice 5: Import YueJing open package (`yuejing.production.v1`) in Settings
      const yjImportText = await cdp.evalJs(`(async () => {
        window.__ubE2e.clickTab('设置');
        const input = await window.__ubE2e.waitFor(
          () => document.querySelector('[data-testid="input-import-archive"]'),
          8000,
          'open archive file input',
        );
        const yjJson = JSON.stringify({
          format: 'yuejing.production.v1',
          world: { format: 'yuejing.world.v1', worldPrompt: 'Android 12 阅境开放包实测守则' },
          cinema: { style: '电影纸墨光影' },
        });
        const file = new File([new TextEncoder().encode(yjJson)], 'yj-open.json', { type: 'application/json' });
        const dt = new DataTransfer();
        dt.items.add(file);
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        const resEl = await window.__ubE2e.waitFor(
          () => {
            const el = document.querySelector('[data-testid="archive-import-result"]');
            return el && el.textContent?.includes('yuejing.production.v1') ? el : null;
          },
          10000,
          'YueJing open package import notice',
        );
        return resEl.textContent.trim();
      })()`);

      assert.match(yjImportText, /yuejing\.production\.v1/, `Unexpected YueJing import notice: ${yjImportText}`);
      return `fate=${slice34Check.fateBadgeText}, imageHits=${telemetry.imageHits}, yjImport=OK`;
    });

    // -----------------------------------------------------------------------
    // Case 7: M3 — Reader In-Book Search, Deduplicated Bookmarks & SillyTavern Theme Import
    // -----------------------------------------------------------------------
    await runCase('7. M3: Reader In-Book Search, Deduplicated Bookmarks & ST Theme Import', async () => {
      // 7a. Import SillyTavern theme JSON in Settings (we are already on Settings from Case 6)
      const themeResult = await cdp.evalJs(`(async () => {
        const input = await window.__ubE2e.waitFor(
          () => document.querySelector('[data-testid="input-import-theme"]'),
          8000,
          'theme import file input',
        );
        const stJson = JSON.stringify({
          name: '安卓酒馆暖纸',
          main_text_color: '#1F1D1A',
          quote_text_color: '#A64B3A',
          chat_tint_color: '#F4F3EE',
          custom_css: '/* android12-st-theme */',
        });
        const file = new File([new TextEncoder().encode(stJson)], 'st-paper.json', { type: 'application/json' });
        const dt = new DataTransfer();
        dt.items.add(file);
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        const notice = await window.__ubE2e.waitFor(
          () => {
            const el = document.querySelector('[data-testid="theme-import-result"]');
            return el && el.textContent?.includes('安卓酒馆暖纸') ? el : null;
          },
          8000,
          'ST theme import notice',
        );
        return notice.textContent.trim();
      })()`);
      assert.match(themeResult, /安卓酒馆暖纸/, `Unexpected ST theme import notice: ${themeResult}`);

      // 7b. Open TXT book on Bookshelf -> add deduplicated bookmark + in-book search -> jump -> return!
      const readerM3 = await cdp.evalJs(`(async () => {
        window.__ubE2e.clickTab('书架');
        await window.__ubE2e.waitFor(
          () => document.querySelectorAll('[data-testid="book-card"]').length >= 2,
          8000,
          'bookshelf cards',
        );
        const txtCard = Array.from(document.querySelectorAll('[data-testid="book-card"]'))
          .find((el) => el.textContent?.includes('青石夜录'));
        if (!txtCard) throw new Error('TXT book card 青石夜录 not found');
        txtCard.querySelector('[data-testid="btn-open-book"]').click();

        await window.__ubE2e.waitFor(
          () => document.querySelector('[data-testid="txt-reader-content"]'),
          8000,
          'TXT reader content',
        );
        document.querySelector('[data-testid="btn-toggle-reader-hud"]').click();
        await window.__ubE2e.sleep(250);
        document.querySelector('[data-testid="btn-toggle-toc"]').click();
        await window.__ubE2e.sleep(250);

        // Bookmarks add & dedup
        document.querySelector('[data-testid="reader-tab-bookmarks"]').click();
        await window.__ubE2e.sleep(200);
        document.querySelector('[data-testid="btn-add-bookmark"]').click();
        await window.__ubE2e.waitFor(
          () => document.querySelectorAll('[data-testid="bookmark-item"]').length === 1,
          5000,
          'first bookmark added',
        );
        document.querySelector('[data-testid="btn-add-bookmark"]').click();
        await window.__ubE2e.sleep(300);
        const bmCountAfterDup = document.querySelectorAll('[data-testid="bookmark-item"]').length;

        // In-book search for "风声渐急" (in Chapter 2) -> click hit -> jump to Chapter 2
        document.querySelector('[data-testid="reader-tab-search"]').click();
        await window.__ubE2e.sleep(200);
        const searchInput = document.querySelector('[data-testid="input-book-search"]');
        window.__ubE2e.setReactValue(searchInput, '风声渐急');
        await window.__ubE2e.sleep(100);
        document.querySelector('[data-testid="btn-submit-book-search"]').click();
        const hitBtn = await window.__ubE2e.waitFor(
          () => document.querySelector('[data-testid="book-search-hit"]'),
          5000,
          'book search hit',
        );
        const hitText = hitBtn.textContent.trim();
        hitBtn.click();
        await window.__ubE2e.sleep(400);
        const footerAfterJump = document.querySelector('[data-testid="reader-footer-bar"]')?.textContent?.trim() || '';

        // Open HUD & click 回到搜索前 -> returns to Chapter 1
        document.querySelector('[data-testid="btn-toggle-reader-hud"]').click();
        const retBtn = await window.__ubE2e.waitFor(
          () => document.querySelector('[data-testid="btn-return-from-search"]'),
          5000,
          'return from search button',
        );
        retBtn.click();
        await window.__ubE2e.sleep(400);
        const footerAfterReturn = document.querySelector('[data-testid="reader-footer-bar"]')?.textContent?.trim() || '';

        return { bmCountAfterDup, hitText, footerAfterJump, footerAfterReturn };
      })()`);

      assert.equal(readerM3.bmCountAfterDup, 1, `Bookmark dedup failed: count=${readerM3.bmCountAfterDup}`);
      assert.ok(readerM3.footerAfterJump.includes('第二章'), `Did not jump to Chapter 2: ${readerM3.footerAfterJump}`);
      assert.ok(readerM3.footerAfterReturn.includes('第一章'), `Did not return to Chapter 1: ${readerM3.footerAfterReturn}`);
      return `stTheme=OK, bmDedup=1, searchJump=Ch2->ReturnCh1`;
    });

    // -----------------------------------------------------------------------
    // Case 8: Zero Unhandled JS Runtime Exceptions Across Full Session
    // -----------------------------------------------------------------------
    await runCase('8. Zero Unhandled JS Runtime Exceptions in WebView 91', async () => {
      assert.equal(
        cdp.runtimeErrors.length,
        0,
        `Detected ${cdp.runtimeErrors.length} unhandled WebView exceptions: ${cdp.runtimeErrors.join(' | ')}`,
      );
      return '0 unhandled exceptions';
    });

    console.log(`\nANDROID_12_EMU_E2E_ALL_PASSED (${results.length}/${results.length})`);
    console.log(`Screenshots saved in: ${shotsDir}`);
  } finally {
    cdp.ws.close();
    server.close();
  }
}

main().catch((err) => {
  console.error('\nANDROID_12_EMU_E2E_FAILED:', err instanceof Error ? err.stack || err.message : err);
  process.exit(1);
});
