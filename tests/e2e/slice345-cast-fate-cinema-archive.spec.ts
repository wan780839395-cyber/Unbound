import { expect, test } from '@playwright/test';

// Valid minimal 1x1 PNG (vermilion pixel)
const SAMPLE_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test.describe('Unbound Slices 3/4/5: Cast Dossier, Inline Fate Dice, Zero-OOC Cinema & Open Archive', () => {
  test('enforces locked cast appearance, inline fate dice, zero-OOC director scene/portrait shots, and YueJing package import', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    const chatPrompts: string[] = [];
    const imagePrompts: string[] = [];

    await page.route('**/__dev_proxy*', async (route) => {
      const reqUrl = new URL(route.request().url());
      const target = reqUrl.searchParams.get('target') || '';

      if (target.endsWith('/chat/completions')) {
        const body = route.request().postDataJSON() as {
          messages: Array<{ role: string; content: string }>;
        };
        chatPrompts.push(body.messages.map((m) => m.content).join('\n'));
        const sse =
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  content: '暮色压低，沈青崖提灯站在渡口石阶上，微风吹动他的藏青粗布长衫。',
                },
              },
            ],
          })}\n\n` + `data: [DONE]\n\n`;
        await route.fulfill({
          status: 200,
          contentType: 'text/event-stream; charset=utf-8',
          body: sse,
        });
        return;
      }

      if (target.endsWith('/images/generations')) {
        const body = route.request().postDataJSON() as { prompt: string };
        imagePrompts.push(body.prompt);
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ data: [{ b64_json: SAMPLE_PNG_B64 }] }),
        });
        return;
      }

      await route.continue();
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    // 1. Add mock HTTPS route
    await page.getByTestId('tab-settings').click();
    await page.getByTestId('input-endpoint-url').fill('https://mock-slice345.local/v1');
    await page.getByTestId('input-model-name').fill('slice345-model');
    await page.getByTestId('btn-save-route').click();

    // 2. Open Theater, create session, enable Inline Fate Dice & add Locked Cast Dossier
    await page.getByTestId('tab-theater').click();
    await page.getByTestId('btn-open-theater-drawer').click();
    await page.getByTestId('btn-new-session').click();
    await page.getByTestId('btn-open-theater-drawer').click();

    await page.getByTestId('toggle-fate-dice').click();
    await page.getByTestId('input-cast-name').fill('沈青崖');
    await page.getByTestId('input-cast-hair').fill('乌黑高马尾');
    await page.getByTestId('input-cast-outfit').fill('藏青粗布长衫');
    await page.getByTestId('btn-add-cast').click();
    await expect(page.getByTestId('cast-dossier-item')).toContainText('沈青崖');

    // Generate Cast Portrait (定妆照) right inside Cast Dossier
    await page.getByTestId('btn-cast-portrait').click();
    await expect(page.getByTestId('cast-portrait-img')).toBeVisible();
    expect(imagePrompts[0]).toContain('角色定妆照');
    expect(imagePrompts[0]).toContain('乌黑高马尾');
    expect(imagePrompts[0]).toContain('藏青粗布长衫');

    await page.getByRole('button', { name: '关闭' }).click();

    // 3. Send a non-trivial action -> verifies single-request inline Fate Dice + Cast Dossier in prompt
    await page.getByTestId('input-theater-action').fill('冒雨冲向渡口拦截那艘可疑乌篷船');
    await page.getByTestId('btn-send-action').click();
    await expect(page.getByTestId('theater-stage')).toContainText('沈青崖提灯站在渡口石阶上');
    await expect(page.getByTestId('fate-outcome-badge')).toBeVisible();

    expect(chatPrompts.length).toBe(1); // 0 extra API calls!
    expect(chatPrompts[0]).toContain('命运因果单次合并判定');
    expect(chatPrompts[0]).toContain('沈青崖');
    expect(chatPrompts[0]).toContain('藏青粗布长衫');

    // 4. Click per-turn "生图" -> verifies zero-OOC scene director shot renders inline beneath turn
    await page.getByTestId('btn-direct-shot').click();
    await expect(page.getByTestId('turn-cinema-shot')).toBeVisible();
    expect(imagePrompts.length).toBe(2);
    expect(imagePrompts[1]).toContain('电影导演分镜');
    expect(imagePrompts[1]).toContain('藏青粗布长衫');

    // 5. Go to Settings -> import YueJing open package (`yuejing.production.v1`) & verify conversion
    await page.getByTestId('tab-settings').click();
    const yjOpenPkg = JSON.stringify({
      format: 'yuejing.production.v1',
      world: {
        format: 'yuejing.world.v1',
        worldPrompt: '阅境古风探案世界守则：线索须有物证。',
      },
      cinema: { style: '水墨电影光影' },
    });
    await page.getByTestId('input-import-archive').setInputFiles({
      name: 'yuejing-world.json',
      mimeType: 'application/json',
      buffer: Buffer.from(yjOpenPkg, 'utf8'),
    });
    await expect(page.getByTestId('archive-import-result')).toContainText('yuejing.production.v1');

    // Verify converted preset appears in Tavern Hub
    await page.getByTestId('tab-tavern').click();
    await expect(page.locator('body')).toContainText('阅境导入预设');

    expect(errors).toEqual([]);
  });
});
