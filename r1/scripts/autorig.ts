/**
 * R1: эксперимент автоматического рига на сторонних изображениях (без дизайнера, без платных API).
 * Вход: SVG/PNG персонажей в полный рост. Растеризация — Chromium (Playwright), анализ — r1/engine/autorig.ts.
 *   npx tsx r1/scripts/autorig.ts <out-dir> <файл>…
 * Результат: r1/characters/autorig-*.character.json, out/autorig-report.json, контрольные изображения скелета.
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { autorig } from '../engine/autorig.js';

const req = createRequire(import.meta.url);
interface PwPage { evaluate<R, A>(fn: (a: A) => Promise<R>, arg: A): Promise<R> }
const pw = (() => { try { return req('playwright'); } catch { return req('/opt/node22/lib/node_modules/playwright'); } })() as { chromium: { launch(): Promise<{ newPage(): Promise<PwPage>; close(): Promise<void> }> } };
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const [out, ...files] = process.argv.slice(2);
if (!out || !files.length) { console.error('autorig <out> <файлы…>'); process.exit(2); }
mkdirSync(out, { recursive: true });
const browser = await pw.chromium.launch();
const page = await browser.newPage();
const report: Record<string, unknown>[] = [];
const PX = 360; // высота растра анализа
for (const f of files) {
  const buf = readFileSync(f); const mime = f.endsWith('.svg') ? 'image/svg+xml' : 'image/png';
  const href = `data:${mime};base64,${buf.toString('base64')}`;
  const t0 = Date.now();
  const r = await page.evaluate(async ({ href, PX }: { href: string; PX: number }) => {
    const im = new Image(); im.src = href; await im.decode();
    const k = PX / (im.naturalHeight || 36); const w = Math.round((im.naturalWidth || 36) * k); const h = PX;
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const cx = cv.getContext('2d')!; cx.drawImage(im, 0, 0, w, h);
    return { w, h, data: Array.from(cx.getImageData(0, 0, w, h).data) };
  }, { href, PX });
  const rasterMs = Date.now() - t0;
  const base = path.basename(f).replace(/\.(svg|png)$/i, '');
  const id = `autorig-${base.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`.slice(0, 40).replace(/-$/, '');
  const res = autorig({ w: r.w, h: r.h, data: Uint8Array.from(r.data) }, href, { id, name: `Авториг ${base}`, height: 460, license: f.includes('/tw/') ? 'CC-BY-4.0 (Twemoji)' : f.includes('/om/') ? 'CC-BY-SA-4.0 (OpenMoji)' : 'неизвестна', ref: base });
  report.push({ file: base, id, rasterMs, ...res.report });
  if (res.character) writeFileSync(path.join(out, `${id}.character.json`), JSON.stringify(res.character));
  console.log(`${base}: ${res.report.ok ? 'OK' : 'FAIL'} лицо=${res.report.face} руки=${res.report.armsSeparated ? 'отделены' : 'шаблон'} ${res.report.ms} мс ${res.report.warnings.join('; ')}`);
}
await browser.close();
writeFileSync(path.join(out, 'autorig-report.json'), JSON.stringify(report, null, 1));
void ROOT;
