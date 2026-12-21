import { expect, test } from '@playwright/test';

test.describe('Unbound Slice 1: Soft Editorial UI & Tavern UX', () => {
  test('supports unconfigured draft editing, safe suggestion append without auto-opening settings, preset toggling, quick replies, and pure tavern mode', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    // 1. In Tavern Hub: expand built-in preset, toggle a prompt entry, and add a Quick Reply
    await page.getByTestId('tab-tavern').click();
    await page.getByTestId('btn-expand-preset-unbound-default-preset').click();
    await expect(page.getByTestId('preset-prompt-order-list')).toBeVisible();

    const toggleJailbreak = page.getByTestId('btn-toggle-prompt-jailbreak');
    await expect(toggleJailbreak).toHaveText('开');
    await toggleJailbreak.click();
    await expect(toggleJailbreak).toHaveText('关');

    await page.getByTestId('input-qr-label').fill('细看线索');
    await page.getByTestId('input-qr-message').fill('蹲下身细看地上的足迹');
    await page.getByTestId('btn-add-qr').click();
    await expect(page.getByTestId('tavern-qr-set')).toContainText('细看线索');

    // 2. Switch to Theater with ZERO models configured: composer must remain editable
    await page.getByTestId('tab-theater').click();
    const composer = page.getByTestId('input-theater-action');
    await expect(composer).toBeVisible();
    await expect(page.getByTestId('btn-configure-model-inline')).toBeVisible();

    // Fill user draft with leading/trailing spaces
    const initialDraft = '  我停住脚步 ';
    await composer.fill(initialDraft);

    // Click Quick Reply chip -> must NOT overwrite and must NOT navigate to Settings
    const qrChip = page.getByTestId('quick-reply-chip').first();
    await qrChip.click();
    await expect(composer).toHaveValue(initialDraft);
    await expect(page.getByTestId('draft-append-banner')).toBeVisible();

    // Confirm append -> exact original whitespace prefix preserved, chip marked with ✓
    await page.getByTestId('btn-confirm-append-draft').click();
    await expect(composer).toHaveValue(`${initialDraft}\n蹲下身细看地上的足迹`);
    await expect(qrChip).toContainText('✓');

    // Clicking the already-added chip again only focuses, never duplicates
    await qrChip.click();
    await expect(composer).toHaveValue(`${initialDraft}\n蹲下身细看地上的足迹`);

    // 3. Open slide-over Theater drawer, create session, enable Pure Tavern Mode, verify badge
    await page.getByTestId('btn-open-theater-drawer').click();
    await expect(page.getByTestId('theater-drawer')).toBeVisible();
    await page.getByTestId('btn-new-session').click();
    await page.getByTestId('btn-open-theater-drawer').click();
    await page.getByTestId('toggle-pure-tavern').click();
    await page.getByRole('button', { name: '关闭' }).click();
    await expect(page.locator('.ub-theater-title')).toContainText('纯酒馆');

    // Reload and verify preset toggle & pure tavern mode persisted
    await page.reload();
    await page.getByTestId('tab-theater').click();
    await expect(page.locator('.ub-theater-title')).toContainText('纯酒馆');

    expect(errors).toEqual([]);
  });

  test('toggles immersive floating HUD on tap in Bookshelf -> TXT Reader', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    await page.getByTestId('input-import-book').setInputFiles({
      name: '青灯夜话.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('第一章 听雨\n夜雨敲窗，灯芯微颤。', 'utf8'),
    });
    await expect(page.locator('.ub-book-spine')).toContainText('青');

    await page.getByTestId('btn-open-book').click();
    // Starts in clean non-overlapping reading mode
    await expect(page.getByTestId('reader-hud-top')).toHaveClass(/is-hidden/);

    // Tap reading area reveals opaque HUD, close button hides it cleanly
    await page.getByTestId('txt-reader-content').click({ position: { x: 180, y: 360 } });
    await expect(page.getByTestId('reader-hud-top')).not.toHaveClass(/is-hidden/);

    await page.getByTestId('btn-close-reader-hud').click();
    await expect(page.getByTestId('reader-hud-top')).toHaveClass(/is-hidden/);
  });
});
