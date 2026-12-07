import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { playwrightEngines, startHarness } from '../scripts/lib/cf07-harness.js';

/* eslint-disable @typescript-eslint/no-explicit-any -- playwright подключается как предустановленная зависимость окружения */

/**
 * CF-07: реальная отрисовка Mini App на узких экранах. Горизонтального переполнения нет ни на одной вкладке,
 * чекбоксы имеют нормальный размер, подписи не наезжают. Chromium обязателен; WebKit — если установлен.
 */
const WIDTHS = [320, 375, 390, 430];
const TABS = ['home', 'scripts', 'content', 'analytics', 'costs', 'settings'];

let h: Awaited<ReturnType<typeof startHarness>>;
const engines: { name: string; launcher: any }[] = [];
beforeAll(async () => {
  h = await startHarness();
  const pw = playwrightEngines();
  engines.push({ name: 'chromium', launcher: pw.chromium });
  if (pw.webkit) engines.push({ name: 'webkit', launcher: pw.webkit });
}, 60_000);
afterAll(async () => {
  await h?.close();
});

async function audit(page: any) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const over: string[] = [];
    for (const el of Array.from(document.querySelectorAll('#v *, nav *')) as HTMLElement[]) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (r.right > vw + 1 || r.left < -1) over.push(`${el.tagName.toLowerCase()}.${el.className}: ${Math.round(r.left)}..${Math.round(r.right)} «${(el.textContent ?? '').slice(0, 30)}»`);
    }
    const boxes = (Array.from(document.querySelectorAll('input[type=checkbox]')) as HTMLElement[]).map((e) => e.getBoundingClientRect().width);
    return { vw, scroll: document.documentElement.scrollWidth, bodyScroll: document.body.scrollWidth, over: over.slice(0, 6), boxes };
  });
}

describe('CF-07: вёрстка Mini App на мобильных ширинах', () => {
  it('нет горизонтального переполнения и корректные чекбоксы (Chromium)', async () => {
    const e = engines.find((x) => x.name === 'chromium')!;
    const browser = await e.launcher.launch({ executablePath: process.env.PW_CHROMIUM || undefined });
    const problems: string[] = [];
    try {
      for (const width of WIDTHS) {
        const ctx = await browser.newContext({ viewport: { width, height: 800 }, isMobile: true, hasTouch: true });
        await ctx.addInitScript(`window.Telegram={WebApp:{initData:${JSON.stringify(h.init())},ready(){},expand(){}}}`);
        await ctx.route('https://telegram.org/**', (r: any) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
        const page = await ctx.newPage();
        await page.goto(`${h.base}/app`);
        await page.waitForSelector('h1');
        for (const t of TABS) {
          await page.click(`#t-${t}`);
          await page.waitForTimeout(400);
          const a = await audit(page);
          if (a.scroll > a.vw || a.bodyScroll > a.vw) problems.push(`${width}px ${t}: scrollWidth ${a.scroll}/${a.bodyScroll} > ${a.vw}`);
          for (const o of a.over) problems.push(`${width}px ${t}: ${o}`);
          for (const b of a.boxes) if (b < 18 || b > 40) problems.push(`${width}px ${t}: чекбокс ${b}px`);
        }
        await ctx.close();
      }
    } finally {
      await browser.close();
    }
    expect(problems).toEqual([]);
  }, 180_000);

  it('чекбокс не растягивается на всю ширину (регрессия input{width:100%})', async () => {
    const e = engines.find((x) => x.name === 'chromium')!;
    const browser = await e.launcher.launch({ executablePath: process.env.PW_CHROMIUM || undefined });
    try {
      const ctx = await browser.newContext({ viewport: { width: 320, height: 800 }, isMobile: true });
      await ctx.addInitScript(`window.Telegram={WebApp:{initData:${JSON.stringify(h.init())},ready(){},expand(){}}}`);
      await ctx.route('https://telegram.org/**', (r: any) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
      const page = await ctx.newPage();
      await page.goto(`${h.base}/app`);
      await page.click('#t-settings');
      await page.waitForSelector('input[type=checkbox]');
      const sizes: number[] = await page.evaluate(() => Array.from(document.querySelectorAll('input[type=checkbox]')).map((e) => e.getBoundingClientRect().width));
      expect(sizes.length).toBeGreaterThan(2);
      for (const s of sizes) expect(s).toBeLessThan(40);
    } finally {
      await browser.close();
    }
  }, 60_000);

  it('WebKit: проверка выполняется, если движок установлен', async () => {
    const e = engines.find((x) => x.name === 'webkit');
    if (!e) return; // WebKit не установлен в окружении — отражено в отчёте
    let browser: any;
    try {
      browser = await e.launcher.launch();
    } catch {
      return; // движок объявлен, но не установлен — честно указано в отчёте
    }
    try {
      const ctx = await browser.newContext({ viewport: { width: 320, height: 800 } });
      await ctx.addInitScript(`window.Telegram={WebApp:{initData:${JSON.stringify(h.init())},ready(){},expand(){}}}`);
      await ctx.route('https://telegram.org/**', (r: any) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
      const page = await ctx.newPage();
      await page.goto(`${h.base}/app`);
      await page.waitForSelector('h1');
      const a = await audit(page);
      expect(a.scroll).toBeLessThanOrEqual(a.vw);
    } finally {
      await browser.close();
    }
  }, 60_000);
});
