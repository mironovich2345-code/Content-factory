import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { PROJECT_ROOT } from '../src/config/env.js';
import type { RecordedCall } from '../src/bot/mockTransport.js';

/**
 * Скриншоты экранов бота. Строятся из РЕАЛЬНЫХ ответов обработчиков бота, записанных scripts/bot-e2e.ts
 * (mock-транспорт), и отрисовываются в виде чата, похожего на Telegram. Это эмуляция: настоящий клиент Telegram
 * не использовался (реальные сообщения — только после разрешения владельца).
 *
 *   npx tsx scripts/bot-screens.ts  → out/bot-screens/NN-*.png
 */
interface Step {
  title: string;
  input: { kind: string; value: string };
  output: RecordedCall[];
}
const srcName = process.env.SCREENS_SRC ?? 'bot-e2e';
const src = path.join(PROJECT_ROOT, 'out', srcName);
const { steps } = JSON.parse(readFileSync(path.join(src, 'transcript.json'), 'utf8')) as { steps: Step[] };
const out = path.join(PROJECT_ROOT, 'out', srcName === 'bot-e2e' ? 'bot-screens' : `${srcName}-screens`);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const thumbs = new Map<string, string>();
function thumb(file: string): string {
  if (!thumbs.has(file)) {
    const jpg = path.join(out, `thumb-${thumbs.size}.jpg`);
    if (existsSync(file)) execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', '3', '-i', file, '-frames:v', '1', '-vf', 'scale=360:-1', jpg]);
    thumbs.set(file, existsSync(jpg) ? `data:image/jpeg;base64,${readFileSync(jpg).toString('base64')}` : '');
  }
  return thumbs.get(file)!;
}

function keyboard(c: RecordedCall): string {
  const m = c.params.reply_markup as { inline_keyboard?: { text: string }[][] } | string | undefined;
  const mk = typeof m === 'string' ? (JSON.parse(m) as { inline_keyboard?: { text: string }[][] }) : m;
  if (!mk?.inline_keyboard?.length) return '';
  return `<div class="kb">${mk.inline_keyboard.map((row) => `<div class="row">${row.map((b) => `<span class="btn">${escHtml(b.text)}</span>`).join('')}</div>`).join('')}</div>`;
}
function replyKeyboard(calls: RecordedCall[]): string {
  const c = [...calls].reverse().find((x) => (x.params.reply_markup as { keyboard?: unknown })?.keyboard);
  const kb = (c?.params.reply_markup as { keyboard?: { text: string }[][] } | undefined)?.keyboard;
  if (!kb) return '';
  return `<div class="reply">${kb.map((row) => `<div class="row">${row.map((b) => `<span class="rbtn">${escHtml(b.text)}</span>`).join('')}</div>`).join('')}</div>`;
}

function render(step: Step): string {
  const bubbles: string[] = [];
  const who = step.input.kind === 'click' ? `нажата кнопка «${escHtml(step.input.value)}»` : escHtml(step.input.value);
  bubbles.push(`<div class="me ${step.input.kind}">${who}</div>`);
  // Прогресс в Telegram — одно сообщение, которое редактируется. Показываем промежуточное состояние и итог.
  const edits = new Map<unknown, RecordedCall[]>();
  for (const c of step.output) if (c.method === 'editMessageText') edits.set(c.params.message_id, [...(edits.get(c.params.message_id) ?? []), c]);
  const keep = new Set<RecordedCall>();
  for (const list of edits.values()) {
    const mid = list.find((c) => /Рендер кадров: \d+ \/ \d+ \([4-6]\d%\)/.test(String(c.params.text))) ?? list[Math.floor(list.length / 2)]!;
    keep.add(mid);
    keep.add(list.at(-1)!);
  }
  for (const c of step.output) {
    if (c.method === 'editMessageText' && !keep.has(c)) continue;
    if (c.method === 'sendMessage') bubbles.push(`<div class="bot">${String(c.params.text)}${keyboard(c)}</div>`);
    else if (c.method === 'editMessageText') bubbles.push(`<div class="bot edited"><span class="tag">сообщение обновлено (${edits.get(c.params.message_id)!.length} раз; показано ${edits.get(c.params.message_id)!.at(-1) === c ? 'итоговое' : 'промежуточное'} состояние)</span>${String(c.params.text)}${keyboard(c)}</div>`);
    else if (c.method === 'sendVideo' || c.method === 'sendDocument') {
      const media = c.method === 'sendVideo' ? `<div class="video"><img src="${thumb(c.file!)}"><span class="play">▶</span></div>` : `<div class="doc">📄 ${escHtml(path.basename(c.file!))}</div>`;
      bubbles.push(`<div class="bot media">${media}<div class="cap">${String(c.params.caption ?? '')}</div>${keyboard(c)}</div>`);
    } else if (c.method === 'answerCallbackQuery' && c.params.text) bubbles.push(`<div class="toast">${escHtml(String(c.params.text))}</div>`);
    else if (c.method === 'editMessageReplyMarkup') bubbles.push(`<div class="sys">кнопки у сообщения убраны</div>`);
  }
  if (!step.output.length) bubbles.push(`<div class="sys">бот не отвечает (сообщение проигнорировано)</div>`);
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  body{margin:0;background:#0e1621;font:15px/1.38 -apple-system,'Segoe UI',Roboto,'DejaVu Sans',sans-serif;color:#f5f5f5;width:430px}
  .top{background:#17212b;padding:12px 16px;display:flex;gap:10px;align-items:center;border-bottom:1px solid #0b1118}
  .ava{width:38px;height:38px;border-radius:50%;background:#c8232c;display:flex;align-items:center;justify-content:center;font-weight:700}
  .name b{display:block}.name small{color:#7f91a4}
  .note{background:#2b2111;color:#f0c674;font-size:12px;padding:6px 16px}
  .step{color:#7f91a4;font-size:12px;text-align:center;padding:10px 16px 0}
  .chat{padding:10px 10px 16px;display:flex;flex-direction:column;gap:8px}
  .me{align-self:flex-end;background:#2b5278;padding:8px 12px;border-radius:14px 14px 4px 14px;max-width:80%}
  .me.click{background:#1f3a52;color:#9cc7ef;font-style:italic;font-size:13px}
  .bot{align-self:flex-start;background:#182533;padding:8px 12px;border-radius:14px 14px 14px 4px;max-width:88%;white-space:pre-wrap;word-wrap:break-word}
  .bot code{font-family:'DejaVu Sans Mono',monospace;font-size:13px;color:#e6b673}
  .bot.edited .tag{display:block;font-size:11px;color:#7f91a4;margin-bottom:2px}
  .kb{margin-top:8px;display:flex;flex-direction:column;gap:4px;white-space:normal}.kb .row{display:flex;gap:4px}
  .btn{flex:1;text-align:center;background:#2b3a4a;border-radius:8px;padding:7px 6px;font-size:13px;color:#fff}
  .media{padding:4px}.video{position:relative}.video img{width:100%;border-radius:10px;display:block}
  .play{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);background:#0009;border-radius:50%;width:54px;height:54px;display:flex;align-items:center;justify-content:center;font-size:24px}
  .doc{background:#22303f;border-radius:10px;padding:14px}.cap{padding:6px 8px 2px}
  .toast{align-self:center;background:#000c;color:#fff;border-radius:10px;padding:8px 14px;font-size:13px;max-width:85%;text-align:center}
  .sys{align-self:center;color:#7f91a4;font-size:12px;font-style:italic}
  .reply{background:#17212b;padding:6px;display:flex;flex-direction:column;gap:5px}.reply .row{display:flex;gap:5px}
  .rbtn{flex:1;text-align:center;background:#2b3a4a;border-radius:8px;padding:9px 4px;font-size:13px}
  </style></head><body>
  <div class="top"><div class="ava">Г</div><div class="name"><b>Content Factory</b><small>@gena_content_factory_bot</small></div></div>
  <div class="note">Эмуляция интерфейса по реальным ответам бота (mock Telegram). Реальные сообщения не отправлялись.</div>
  <div class="step">${escHtml(step.title)}</div>
  <div class="chat">${bubbles.join('\n')}</div>${replyKeyboard(step.output)}</body></html>`;
}

// Playwright не входит в зависимости проекта: используется предустановленный в среде разработки (NODE_PATH).
interface Page {
  goto(url: string): Promise<unknown>;
  screenshot(o: { path: string; fullPage: boolean }): Promise<unknown>;
}
const { chromium } = createRequire(import.meta.url)('playwright') as {
  chromium: { launch(): Promise<{ newPage(o: object): Promise<Page>; close(): Promise<void> }> };
};
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 430, height: 800 }, deviceScaleFactor: 2 });
const files: string[] = [];
for (const [i, step] of steps.entries()) {
  const html = path.join(out, `step-${i}.html`);
  writeFileSync(html, render(step));
  await page.goto(`file://${html}`);
  const name = `${String(i + 1).padStart(2, '0')}-${step.title.toLowerCase().replace(/[^a-zа-яё0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 40)}.png`;
  await page.screenshot({ path: path.join(out, name), fullPage: true });
  files.push(name);
}
await browser.close();
console.log(files.join('\n'));
