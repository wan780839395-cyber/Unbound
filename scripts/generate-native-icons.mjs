import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const sourcePath = path.join(root, 'public', 'icons', 'app-icon-source.jpg');
const webIconOut = path.join(root, 'public', 'icons', 'app-icon.png');
const bgColor = '#F4F3EE';

const iosIconPath = path.join(
  root,
  'ios',
  'App',
  'App',
  'Assets.xcassets',
  'AppIcon.appiconset',
  'AppIcon-512@2x.png',
);

const androidTargets = [
  { dir: 'mipmap-mdpi', launcher: 48, foreground: 108 },
  { dir: 'mipmap-hdpi', launcher: 72, foreground: 162 },
  { dir: 'mipmap-xhdpi', launcher: 96, foreground: 216 },
  { dir: 'mipmap-xxhdpi', launcher: 144, foreground: 324 },
  { dir: 'mipmap-xxxhdpi', launcher: 192, foreground: 432 },
];

const imageBase64 = fs.readFileSync(sourcePath).toString('base64');
const dataUri = `data:image/jpeg;base64,${imageBase64}`;

async function renderPng(page, size, outPath, paddingRatio = 0) {
  await page.setViewportSize({ width: size, height: size });
  const inset = Math.round(size * paddingRatio);
  const inner = size - inset * 2;
  await page.setContent(`
    <!doctype html>
    <html>
      <body style="margin:0;padding:0;width:${size}px;height:${size}px;background:${bgColor};display:flex;align-items:center;justify-content:center;overflow:hidden;">
        <img src="${dataUri}" style="width:${inner}px;height:${inner}px;object-fit:cover;display:block;" />
      </body>
    </html>
  `);
  await page.waitForLoadState('load');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  await page.screenshot({ path: outPath, type: 'png' });
}

async function main() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });

    await renderPng(page, 256, webIconOut, 0);
    console.log(`Generated Web UI icon -> ${path.relative(root, webIconOut)}`);

    if (fs.existsSync(path.dirname(iosIconPath))) {
      await renderPng(page, 1024, iosIconPath, 0);
      console.log(`Generated iOS 1024x1024 icon -> ${path.relative(root, iosIconPath)}`);
    }

    const androidResDir = path.join(root, 'android', 'app', 'src', 'main', 'res');
    if (fs.existsSync(androidResDir)) {
      for (const target of androidTargets) {
        const dirPath = path.join(androidResDir, target.dir);
        await renderPng(page, target.launcher, path.join(dirPath, 'ic_launcher.png'), 0);
        await renderPng(page, target.launcher, path.join(dirPath, 'ic_launcher_round.png'), 0);
        await renderPng(
          page,
          target.foreground,
          path.join(dirPath, 'ic_launcher_foreground.png'),
          0.14,
        );
      }
      console.log('Generated Android mipmap launcher & foreground icons');
    }
  } finally {
    await browser.close();
  }
}

await main();
