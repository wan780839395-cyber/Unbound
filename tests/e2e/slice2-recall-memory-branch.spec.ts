import { expect, test } from '@playwright/test';

test.describe('Unbound Slice 2: Spoiler-Safe Dual-Hop Recall, Branch Memory Repair & Fork Tree', () => {
  test('recalls read-so-far canon without spoilers, preserves prose on bad memory JSON, repairs after explicit preview, and forks non-destructively', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    const capturedBodies: Array<{ messages: Array<{ role: string; content: string }> }> = [];
    let chatCallCount = 0;

    // Intercept Vite dev proxy calls to mock an OpenAI SSE endpoint end-to-end
    await page.route('**/__dev_proxy*', async (route) => {
      const reqUrl = new URL(route.request().url());
      const target = reqUrl.searchParams.get('target') || '';

      if (target.endsWith('/models')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ data: [{ id: 'slice2-mock-model' }] }),
        });
        return;
      }

      if (target.endsWith('/chat/completions')) {
        chatCallCount += 1;
        const body = route.request().postDataJSON() as {
          messages: Array<{ role: string; content: string }>;
        };
        capturedBodies.push(body);
        const joinedPrompt = body.messages.map((m) => m.content).join('\n');

        let replyText = '';
        if (joinedPrompt.includes('故事场记校验器')) {
          // Explicit user-confirmed remote memory repair response
          replyText = JSON.stringify([
            {
              kind: 'possession',
              subject: '铜钥匙',
              value: '阿宁',
              evidence: '阿宁从我手里接过了铜钥匙。',
            },
          ]);
        } else if (chatCallCount === 1) {
          // Turn 1: Intentionally emit malformed <UB_MEMORY_V1> JSON -> prose must survive & turn marked pending!
          replyText =
            '夜雾渐浓，阿宁从我手里接过了铜钥匙。\n<UB_MEMORY_V1>\n{not-valid-json';
        } else {
          // Child branch turn: key returned to 我
          replyText =
            '在分叉路线上，阿宁把铜钥匙还给了我。\n<UB_MEMORY_V1>\n[{"kind":"possession","subject":"铜钥匙","value":"我","evidence":"阿宁把铜钥匙还给了我。"}]';
        }

        const ssePayload =
          `data: ${JSON.stringify({ choices: [{ delta: { content: replyText } }] })}\n\n` +
          `data: [DONE]\n\n`;

        await route.fulfill({
          status: 200,
          contentType: 'text/event-stream; charset=utf-8',
          body: ssePayload,
        });
        return;
      }

      await route.continue();
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    // 1. Configure a mock HTTPS model route
    await page.getByTestId('tab-settings').click();
    await page.getByTestId('input-endpoint-url').fill('https://mock-slice2.local/v1');
    await page.getByTestId('input-model-name').fill('slice2-mock-model');
    await page.getByTestId('btn-save-route').click();
    await expect(page.getByTestId('model-route-item')).toContainText('slice2-mock-model');

    // 2. Import 3-chapter TXT book, navigate to Chapter 2 (leaving Chapter 3 UNREAD!), and enter Theater
    await page.getByTestId('tab-bookshelf').click();
    const bookContent = [
      '第一章 青石古井',
      '十年前的雨夜，【玄铁印】被藏进了荒园深处的【青石古井】石缝里。',
      '',
      '第二章 渡口重逢',
      '【沈青崖】在渡口低声提起【青石古井】，说当年有人留下半截红绳。',
      '',
      '第三章 终局剧透',
      '幕后真正的黑手竟然是【红衣阁主】，他藏在城南密室。',
    ].join('\n');

    await page.getByTestId('input-import-book').setInputFiles({
      name: '青石古卷.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(bookContent, 'utf8'),
    });
    await page.getByTestId('btn-open-book').first().click();

    // Open Reader HUD -> TOC -> jump to Chapter 2 -> re-open HUD -> Start Theater from Chapter 2
    await page.getByTestId('btn-toggle-reader-hud').click();
    await page.getByTestId('btn-toggle-toc').click();
    await page.getByRole('button', { name: /第二章 渡口重逢/ }).click();
    await page.getByTestId('btn-toggle-reader-hud').click();
    await page.getByRole('button', { name: '从此处入戏' }).click();
    await expect(page.getByTestId('input-theater-action')).toBeVisible();

    // 3. Send Turn 1 asking about 沈青崖 -> verifies dual-hop recall hits Ch.1+Ch.2, ZERO Ch.3 spoiler!
    await page.getByTestId('input-theater-action').fill('向沈青崖打听渡口的旧事');
    await page.getByTestId('btn-send-action').click();
    await expect(page.getByTestId('theater-stage')).toContainText('阿宁从我手里接过了铜钥匙。');
    // Protocol marker must never leak into visible story prose
    await expect(page.getByTestId('theater-stage')).not.toContainText('<UB_MEMORY_V1>');

    expect(capturedBodies.length).toBe(1);
    const turn1Prompt = capturedBodies[0].messages.map((m) => m.content).join('\n');
    expect(turn1Prompt).toContain('原著防剧透双跳召回');
    expect(turn1Prompt).toContain('玄铁印');
    expect(turn1Prompt).not.toContain('红衣阁主');

    // 4. Reload page to prove prose & pending memory state persist cleanly
    await page.reload();
    await page.getByTestId('tab-theater').click();
    await expect(page.getByTestId('theater-stage')).toContainText('阿宁从我手里接过了铜钥匙。');

    // 5. Open Drawer -> pending item present -> preview repair does NOT send network early -> confirm sends repair!
    await page.getByTestId('btn-open-theater-drawer').click();
    await expect(page.getByTestId('memory-pending-item')).toHaveCount(1);
    const callsBeforePreview = chatCallCount;
    await page.getByTestId('btn-preview-memory-repair').click();
    await expect(page.getByTestId('memory-repair-preview')).toContainText('https://mock-slice2.local/v1');
    expect(chatCallCount).toBe(callsBeforePreview); // Preview NEVER spends network!

    await page.getByTestId('btn-confirm-memory-repair').click();
    await expect(page.getByTestId('memory-pending-item')).toHaveCount(0);
    await expect(page.getByTestId('memory-fact-item')).toContainText('铜钥匙 → 阿宁');

    // Close drawer
    await page.getByRole('button', { name: '关闭' }).click();

    // 6. Fork non-destructively from the last turn (ZERO extra model calls!)
    const callsBeforeFork = chatCallCount;
    await page.getByTestId('btn-fork-turn').last().click();
    expect(chatCallCount).toBe(callsBeforeFork);

    // Continue on child branch -> key returned to 我
    await page.getByTestId('input-theater-action').fill('请阿宁把钥匙交还');
    await page.getByTestId('btn-send-action').click();
    await expect(page.getByTestId('theater-stage')).toContainText('阿宁把铜钥匙还给了我。');

    // Open Drawer -> verify 2-node branch tree & parent diff showing 阿宁 vs 我
    await page.getByTestId('btn-open-theater-drawer').click();
    await expect(page.getByTestId('branch-tree-node')).toHaveCount(2);
    await page.getByTestId('btn-toggle-branch-diff').click();
    await expect(page.getByTestId('branch-diff-panel')).toContainText('父分支：');
    await expect(page.getByTestId('branch-diff-panel')).toContainText('铜钥匙 → 阿宁');
    await expect(page.getByTestId('branch-diff-panel')).toContainText('本分支：');
    await expect(page.getByTestId('branch-diff-panel')).toContainText('铜钥匙 → 我');

    expect(errors).toEqual([]);
  });
});
