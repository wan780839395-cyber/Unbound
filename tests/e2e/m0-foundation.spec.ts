import { expect, test } from '@playwright/test';

test.describe('Unbound M0 Foundation', () => {
  test('persists theme/custom CSS, passes storage/vault probe, and streams real SSE without scroll jump', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: /未完/ })).toBeVisible();

    // 1. Switch to Settings tab, toggle Ink Night, inject custom CSS, and run storage/file/vault probe
    await page.getByTestId('tab-settings').click();
    await page.getByTestId('btn-theme-ink').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'ink-night');

    const customCss = '.ub-card { outline: 1px dashed rgba(217, 98, 75, 0.35); }';
    await page.getByTestId('input-custom-css').fill(customCss);
    await expect
      .poll(() => page.locator('#unbound-user-custom-css').textContent())
      .toBe(customCss);

    await page.getByTestId('btn-run-storage-probe').click();
    await expect(page.getByTestId('storage-probe-result')).toContainText('全部通过');

    // 2. Reload and confirm theme + custom CSS persisted in IndexedDB StoragePort
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'ink-night');
    await expect
      .poll(() => page.locator('#unbound-user-custom-css').textContent())
      .toBe(customCss);

    // 3. Switch to Theater tab and verify real incremental multi-chunk SSE streaming
    await page.getByTestId('tab-theater').click();
    await page.getByTestId('btn-trigger-offline-sse').click();

    await expect(page.getByTestId('theater-status')).toContainText('流式演示完成', {
      timeout: 10_000,
    });
    const turnText = await page.getByTestId('theater-turn').last().textContent();
    expect(turnText).toContain('「未完」的流式通道已经打通');
    expect(turnText).toContain('不受既定结局束缚');

    // 4. Verify non-jumping scroll protection when conversation overflows and user scrolls up
    const stage = page.getByTestId('theater-stage');
    const demoBtn = page.getByTestId('btn-trigger-offline-sse');
    for (let i = 0; i < 6; i += 1) {
      const overflow = await stage.evaluate((el) => el.scrollHeight - el.clientHeight);
      if (overflow > 80) break;
      const beforeCount = await page.getByTestId('theater-turn').count();
      await demoBtn.click();
      await expect(page.getByTestId('theater-turn')).toHaveCount(beforeCount + 1);
      await expect(demoBtn).toBeEnabled({ timeout: 10_000 });
    }
    const overflowBefore = await stage.evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(overflowBefore).toBeGreaterThan(80);

    await stage.evaluate((el) => {
      el.scrollTop = 0;
      el.dispatchEvent(new Event('scroll'));
    });
    await expect(page.getByTestId('theater-status')).toContainText('回看保护中');

    const countBeforeProtectedStream = await page.getByTestId('theater-turn').count();
    await demoBtn.click();
    await expect(page.getByTestId('theater-turn')).toHaveCount(countBeforeProtectedStream + 1);
    await expect(demoBtn).toBeEnabled({ timeout: 10_000 });
    const scrollTopAfter = await stage.evaluate((el) => el.scrollTop);
    expect(scrollTopAfter).toBe(0);

    expect(errors).toEqual([]);
  });
});
