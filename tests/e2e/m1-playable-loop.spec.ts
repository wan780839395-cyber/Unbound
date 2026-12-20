import { expect, test } from '@playwright/test';

test.describe('Unbound M1 Playable Loop', () => {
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

    // 2. Open TXT reader, navigate via TOC to Chapter 2, and launch Unbound Theater from reading position
    await page.getByTestId('btn-open-book').click();
    await expect(page.getByTestId('book-reader-view')).toBeVisible();
    await expect(page.getByTestId('txt-reader-content')).toContainText('大雪封江');

    await page.getByTestId('btn-toggle-toc').click();
    await page.getByTestId('reader-toc').getByRole('button', { name: '第二章 未完书肆' }).click();
    await expect(page.getByTestId('txt-reader-content')).toContainText('未曾装订的新稿');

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
