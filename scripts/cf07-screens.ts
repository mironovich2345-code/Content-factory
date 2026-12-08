import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { playwrightEngines, startHarness } from './lib/cf07-harness.js';

/* eslint-disable @typescript-eslint/no-explicit-any -- playwright подключается как предустановленная зависимость окружения */
/**
 * Скриншоты Mini App CF-07 (очередь сценариев) на моках: ширины 320/375/390/430, Chromium. Платных запросов нет.
 *   npx tsx scripts/cf07-screens.ts   → docs/cf07/*.png
 */
const OUT = path.resolve('docs/cf07');
mkdirSync(OUT, { recursive: true });
const h = await startHarness();
const { chromium } = playwrightEngines();
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM || undefined });

async function open(width: number) {
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await ctx.addInitScript(`window.Telegram={WebApp:{initData:${JSON.stringify(h.init())},ready(){},expand(){}}}`);
  await ctx.route('https://telegram.org/**', (r: any) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
  const page = await ctx.newPage();
  await page.goto(`${h.base}/app`);
  await page.waitForSelector('h1');
  return page;
}

const page = await open(390);
await page.waitForTimeout(500);
await page.screenshot({ path: path.join(OUT, 'miniapp-1-home.png'), fullPage: true });
await page.click('#t-scripts');
await page.waitForTimeout(600);
await page.screenshot({ path: path.join(OUT, 'miniapp-2-queue.png'), fullPage: true });
// импорт примера пакета через форму
await page.fill('textarea', readFileSync('docs/cf07/example-package.json', 'utf8'));
await page.click('text=Импортировать');
await page.waitForSelector('text=Результат импорта');
await page.waitForTimeout(500);
await page.screenshot({ path: path.join(OUT, 'miniapp-3-import-report.png'), fullPage: true });
// предпросмотр первого сценария
await page.locator('text=👁').first().click();
await page.waitForTimeout(500);
await page.screenshot({ path: path.join(OUT, 'miniapp-4-preview.png'), fullPage: true });
await page.click('#t-content');
await page.waitForTimeout(600);
await page.screenshot({ path: path.join(OUT, 'miniapp-5-content.png'), fullPage: true });
await page.click('#t-settings');
await page.waitForTimeout(600);
await page.screenshot({ path: path.join(OUT, 'miniapp-6-settings-checkboxes.png'), fullPage: true });
for (const w of [320, 375, 430]) {
  const p = await open(w);
  await p.click('#t-scripts');
  await p.waitForTimeout(600);
  await p.screenshot({ path: path.join(OUT, `miniapp-queue-${w}.png`), fullPage: true });
}
await browser.close();
await h.close();
console.log('готово:', OUT);
process.exit(0);
