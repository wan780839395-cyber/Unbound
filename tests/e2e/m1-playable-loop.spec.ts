import { expect, test } from '@playwright/test';

function buildStoredZip(files: Array<{ name: string; data: Buffer }>): Buffer {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  };

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const crc = crc32(file.data);
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(file.data.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(file.data.length, 20);
    central.writeUInt32LE(file.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    localParts.push(local, file.data);
    centralParts.push(central);
    offset += local.length + file.data.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function makeTestEpubBuffer(): Buffer {
  const styleCss = `
    h1.centered-title { text-align: center; letter-spacing: 0.12em; margin: 1.2em 0; }
    p.indented { text-indent: 2em; }
  `;
  const longParas = Array.from(
    { length: 45 },
    (_, i) =>
      `<p class="indented">第 ${i + 1} 段：长街暮雨落下，旧书肆的木门微微开启，灯火在纸页上投出温润的光影，每一页都尚未收尾。</p>`,
  ).join('\n');

  const ch1 = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第一章</title><link rel="stylesheet" type="text/css" href="style.css"/></head><body><h1 class="centered-title">第一章 暮雨</h1>${longParas}</body></html>`;
  const ch2 = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第二章</title><link rel="stylesheet" type="text/css" href="style.css"/></head><body><h1 class="centered-title">第二章 归途</h1><p class="indented">雨停之后的石阶格外安静。</p></body></html>`;
  const nav = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body><nav epub:type="toc"><ol><li><a href="ch1.xhtml">第一章 暮雨</a></li><li><a href="ch2.xhtml">第二章 归途</a></li></ol></nav></body></html>`;
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:unbound-test-epub</dc:identifier>
    <dc:title>测试卷宗</dc:title>
    <dc:language>zh-CN</dc:language>
    <meta property="dcterms:modified">2026-12-20T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="css" href="style.css" media-type="text/css"/>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="ch1"/><itemref idref="ch2"/></spine>
</package>`;
  const container = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`;

  return buildStoredZip([
    { name: 'mimetype', data: Buffer.from('application/epub+zip', 'ascii') },
    { name: 'META-INF/container.xml', data: Buffer.from(container, 'utf8') },
    { name: 'OEBPS/content.opf', data: Buffer.from(opf, 'utf8') },
    { name: 'OEBPS/style.css', data: Buffer.from(styleCss, 'utf8') },
    { name: 'OEBPS/nav.xhtml', data: Buffer.from(nav, 'utf8') },
    { name: 'OEBPS/ch1.xhtml', data: Buffer.from(ch1, 'utf8') },
    { name: 'OEBPS/ch2.xhtml', data: Buffer.from(ch2, 'utf8') },
  ]);
}

test.describe('Unbound M1 Playable Loop', () => {
  test('locks bottom dock on 390x844 mobile viewport and scrolls tall Settings/Tavern tabs cleanly', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    const tabbar = page.locator('nav[role="tablist"]');
    const tabs = ['tab-bookshelf', 'tab-theater', 'tab-tavern', 'tab-settings'] as const;

    for (const tabId of tabs) {
      await page.getByTestId(tabId).click();
      await expect(tabbar).toBeVisible();
      const box = await tabbar.boundingBox();
      expect(box).not.toBeNull();
      // Dock must be strictly pinned to bottom of 844px viewport (no white gap below, never pushed off-screen)
      expect(Math.abs((box?.y ?? 0) + (box?.height ?? 0) - 844)).toBeLessThanOrEqual(2);
    }

    // Settings tab is tall: verify `.ub-main` scrolls while bottom dock stays fixed
    const main = page.locator('main.ub-main');
    const scrollable = await main.evaluate((el) => el.scrollHeight > el.clientHeight);
    expect(scrollable).toBe(true);
    await main.evaluate((el) => {
      el.scrollTop = 320;
    });
    const scrolledTop = await main.evaluate((el) => el.scrollTop);
    expect(scrolledTop).toBeGreaterThan(100);
    const dockAfterScroll = await tabbar.boundingBox();
    expect(Math.abs((dockAfterScroll?.y ?? 0) + (dockAfterScroll?.height ?? 0) - 844)).toBeLessThanOrEqual(2);
  });

  test('reads EPUB as one unbroken continuous receipt across chapters and supports mouse drag in paginated mode (even on WebViews lacking Object.groupBy)', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    // Simulate Android 12 WebView / iOS 16.6 Safari lacking ES2024 Object.groupBy & Map.groupBy
    await page.addInitScript(() => {
      delete (Object as unknown as Record<string, unknown>).groupBy;
      delete (Map as unknown as Record<string, unknown>).groupBy;
    });

    await page.goto('/');
    await page.getByTestId('input-import-book').setInputFiles({
      name: '测试卷宗.epub',
      mimeType: 'application/epub+zip',
      buffer: makeTestEpubBuffer(),
    });

    await expect(page.getByTestId('book-card')).toContainText('测试卷宗');
    await page.getByTestId('btn-open-book').click();

    // 1. Continuous receipt scroll: Chapter 1 and Chapter 2 are seamlessly stitched with full author CSS preserved
    const receipt = page.getByTestId('epub-receipt-scroll');
    await expect(receipt).toBeVisible();
    const frame0 = page.getByTestId('epub-section-frame-0').contentFrame();
    const frame1 = page.getByTestId('epub-section-frame-1').contentFrame();
    await expect(frame0.locator('h1.centered-title')).toHaveText('第一章 暮雨');
    await expect(frame1.locator('h1.centered-title')).toHaveText('第二章 归途');

    // Verify EPUB author CSS stylesheet (text-align: center + text-indent: 2em) is actually preserved!
    const h1Align = await frame0
      .locator('h1.centered-title')
      .evaluate((el) => getComputedStyle(el).textAlign);
    expect(h1Align).toBe('center');
    const pIndent = await frame0
      .locator('p.indented')
      .first()
      .evaluate((el) => parseFloat(getComputedStyle(el).textIndent));
    expect(pIndent).toBeGreaterThan(20);

    // Verify reader HUD starts hidden (zero overlap on text) and becomes solid opaque when toggled
    await expect(page.getByTestId('reader-hud-top')).toHaveClass(/is-hidden/);
    await page.getByTestId('btn-toggle-reader-hud').click();
    await expect(page.getByTestId('reader-hud-bottom')).not.toHaveClass(/is-hidden/);
    const hudBg = await page
      .getByTestId('reader-hud-bottom')
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(hudBg).not.toBe('rgba(0, 0, 0, 0)');
    expect(hudBg).not.toBe('transparent');

    // Close HUD before scrolling so reading view is clean
    await page.getByTestId('btn-close-reader-hud').click();
    const receiptBox = await receipt.boundingBox();
    expect(receiptBox).not.toBeNull();
    await page.mouse.move(
      (receiptBox?.x ?? 0) + (receiptBox?.width ?? 400) / 2,
      (receiptBox?.y ?? 0) + (receiptBox?.height ?? 400) / 2,
    );
    await page.mouse.wheel(0, 700);
    await expect.poll(() => receipt.evaluate((el) => el.scrollTop)).toBeGreaterThan(200);

    // 2. Open HUD, switch to paginated mode, and verify horizontal mouse drag turns the page
    await page.getByTestId('btn-toggle-reader-hud').click();
    await page.getByTestId('btn-toggle-epub-flow').click();
    await page.getByTestId('btn-close-reader-hud').click();
    await expect(page.getByTestId('epub-reader-host')).toBeVisible();
    await page.waitForTimeout(500);
    const beforeDragText = await page.locator('.ub-epub-pager').textContent();

    const hostBox = await page.getByTestId('epub-reader-host').boundingBox();
    expect(hostBox).not.toBeNull();
    const cx = (hostBox?.x ?? 0) + (hostBox?.width ?? 400) / 2;
    const cy = (hostBox?.y ?? 0) + (hostBox?.height ?? 400) / 2;
    await page.mouse.move(cx + 120, cy);
    await page.mouse.down();
    await page.mouse.move(cx - 120, cy, { steps: 6 });
    await page.mouse.up();
    await expect
      .poll(async () => await page.locator('.ub-epub-pager').textContent())
      .not.toBe(beforeDragText);
    expect(errors).toEqual([]);
  });
  test('imports local TXT book, reads chapters, enters Unbound Theater with canon handoff, and isolates sandboxed HTML card', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    await page.goto('/');

    // 1. Import a real Chinese TXT novel on Bookshelf
    const sampleNovel = [
      '第一章 寒江孤影',
      '大雪封江，渡口只剩一盏摇晃的纸灯笼。',
      '第二章 未完书肆',
      '推开老书肆的木门，案上摊着一本未曾装订的新稿。',
    ].join('\n');

    await page.getByTestId('input-import-book').setInputFiles({
      name: '长夜未央.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(sampleNovel, 'utf8'),
    });

    await expect(page.getByTestId('bookshelf-count')).toContainText('1 本');
    await expect(page.getByTestId('book-card')).toContainText('长夜未央');

    // 2. Open TXT reader, reveal HUD, navigate via TOC to Chapter 2, and launch Unbound Theater from reading position
    await page.getByTestId('btn-open-book').click();
    await expect(page.getByTestId('book-reader-view')).toBeVisible();
    await expect(page.getByTestId('txt-reader-content')).toContainText('大雪封江');

    await page.getByTestId('btn-toggle-reader-hud').click();
    await page.getByTestId('btn-toggle-toc').click();
    await page.getByTestId('reader-toc').getByRole('button', { name: '第二章 未完书肆' }).click();
    await expect(page.getByTestId('txt-reader-content')).toContainText('未曾装订的新稿');

    await page.getByTestId('btn-toggle-reader-hud').click();
    await page.getByTestId('btn-enter-theater-from-reader').click();
    await expect(page.getByTestId('theater-turn').first()).toContainText('长夜未央');
    await expect(page.getByTestId('theater-turn').first()).toContainText('未曾装订的新稿');

    // 3. Import a SillyTavern V2 Character Card containing an interactive HTML frontend card
    await page.getByTestId('tab-tavern').click();
    const htmlCardSnippet = [
      '前情提要：风声掠过屋檐。',
      '```html',
      '<div id="panel">',
      '  <div id="iso">checking...</div>',
      '  <button id="act" type="button">触发行动建议</button>',
      '</div>',
      '<script>',
      '  (function () {',
      '    var isolated = false;',
      '    try { void window.parent.localStorage.length; } catch (e) { isolated = true; }',
      '    document.getElementById("iso").textContent = isolated ? "ISOLATED_OK" : "LEAKED";',
      '    document.getElementById("act").addEventListener("click", function () {',
      '      window.UnboundCardBridge.setVar("hp", "98");',
      '      window.UnboundCardBridge.suggestAction("拔剑出鞘，迎向风雪");',
      '    });',
      '  })();',
      '</script>',
      '```',
    ].join('\n');

    const cardJson = JSON.stringify({
      spec: 'chara_card_v2',
      spec_version: '2.0',
      data: {
        name: '青衣客',
        description: '执剑守夜人',
        first_mes: htmlCardSnippet,
      },
    });

    await page.getByTestId('input-import-card').setInputFiles({
      name: 'qingyike.json',
      mimeType: 'application/json',
      buffer: Buffer.from(cardJson, 'utf8'),
    });

    await expect(page.getByTestId('tavern-card-item')).toContainText('青衣客');

    // 4. Start Theater session with card & verify strict iframe sandbox isolation + whitelisted postMessage bridge
    await page.getByTestId('btn-start-card-session').click();
    const sandboxWrap = page.getByTestId('sandboxed-html-card');
    await expect(sandboxWrap).toBeVisible();

    const iframe = sandboxWrap.locator('iframe');
    await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts');

    const frame = sandboxWrap.locator('iframe').contentFrame();
    await expect(frame.locator('#iso')).toHaveText('ISOLATED_OK');

    await frame.locator('#act').click();
    await expect(page.getByTestId('input-theater-action')).toHaveValue('拔剑出鞘，迎向风雪');

    // Verify session persists across full reload
    await page.reload();
    await page.getByTestId('tab-theater').click();
    await expect(page.getByTestId('sandboxed-html-card')).toBeVisible();

    expect(errors).toEqual([]);
  });
});
