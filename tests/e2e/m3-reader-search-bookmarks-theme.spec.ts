import { expect, test } from '@playwright/test';

test.describe('Unbound M3: Reader In-Book Search, Deduplicated Bookmarks & SillyTavern Theme Import', () => {
  test('searches book text without mutating progress, jumps & returns to pre-search spot, deduplicates bookmarks, and imports ST theme', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    // 1. Import 3-chapter TXT book & open Reader
    const bookText = [
      '第一章 廊下初逢',
      '初春细雨打湿了青瓦，屋檐下挂着一盏旧纸灯。',
      '',
      '第二章 石桥残碑',
      '桥头石碑刻着半行残句，无人知晓来历。',
      '',
      '第三章 密匣玄机',
      '暗格深处藏着一枚镌刻云纹的【玄铁玉佩】，散发着微弱寒意。',
    ].join('\n');

    await page.getByTestId('input-import-book').setInputFiles({
      name: '云纹旧事.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(bookText, 'utf8'),
    });
    await page.getByTestId('btn-open-book').first().click();

    // 2. Open HUD -> Directory -> Bookmarks tab: add bookmark, verify dedup on second add!
    await page.getByTestId('btn-toggle-reader-hud').click();
    await page.getByTestId('btn-toggle-toc').click();
    await page.getByTestId('reader-tab-bookmarks').click();
    await page.getByTestId('btn-add-bookmark').click();
    await expect(page.getByTestId('bookmark-item')).toHaveCount(1);
    await page.getByTestId('btn-add-bookmark').click();
    await expect(page.getByTestId('bookmark-item')).toHaveCount(1);
    await expect(page.getByTestId('bookmark-notice')).toContainText('已有书签');

    // 3. Switch to In-Book Search tab -> search for "玄铁玉佩" (in Chapter 3) -> click hit -> jump -> return!
    await page.getByTestId('reader-tab-search').click();
    await page.getByTestId('input-book-search').fill('玄铁玉佩');
    await page.getByTestId('btn-submit-book-search').click();
    await expect(page.getByTestId('book-search-summary')).toContainText('1 条命中');
    await expect(page.getByTestId('book-search-hit').first()).toContainText('第三章 密匣玄机');

    // Clicking hit jumps to Chapter 3 & reveals "回到搜索前" button in top HUD
    await page.getByTestId('book-search-hit').first().click();
    await expect(page.getByTestId('reader-footer-bar')).toContainText('第三章 密匣玄机');

    await page.getByTestId('btn-toggle-reader-hud').click();
    await expect(page.getByTestId('btn-return-from-search')).toBeVisible();
    await page.getByTestId('btn-return-from-search').click();
    await expect(page.getByTestId('reader-footer-bar')).toContainText('第一章 廊下初逢');

    // Return to Bookshelf -> Settings -> Import SillyTavern Theme JSON!
    await page.getByTestId('btn-toggle-reader-hud').click();
    await page.getByRole('button', { name: '← 书架' }).click();
    await page.getByTestId('tab-settings').click();

    const stThemeJson = JSON.stringify({
      name: '松墨酒馆夜色',
      main_text_color: '#EAE4D8',
      quote_text_color: '#C85A3F',
      chat_tint_color: '#14171A',
      bot_mes_blur_tint_color: '#1E2228',
      custom_css: '/* st-theme-m3 */',
    });
    await page.getByTestId('input-import-theme').setInputFiles({
      name: 'st-night.json',
      mimeType: 'application/json',
      buffer: Buffer.from(stThemeJson, 'utf8'),
    });
    await expect(page.getByTestId('theme-import-result')).toContainText('松墨酒馆夜色');
    await expect(page.getByTestId('input-custom-css')).toHaveValue('/* st-theme-m3 */');

    expect(errors).toEqual([]);
  });
});
