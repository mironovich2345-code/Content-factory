import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../src/config/env.js';
import { runBotAudit } from '../src/bot/uxAudit.js';
import { NOTICE_MAX } from '../src/bot/ui.js';

/**
 * UX-аудит Telegram-бота (CF-03.3.4): все пользовательские сценарии на имитации Telegram (бесплатно, без сети).
 * Записывает каждое сообщение бота в out/bot-audit/<label>.{md,json}.
 *   npx tsx scripts/bot-audit.ts before|after
 */
const label = process.argv[2] ?? 'after';
const outDir = path.join(PROJECT_ROOT, 'out', 'bot-audit');
const flows = await runBotAudit(path.join(outDir, `data-${label}`));
const visible = (t: string) => t.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, `${label}.json`), JSON.stringify(flows, null, 2));
const md: string[] = [`# Сообщения бота — ${label}`, ''];
let total = 0;
let over = 0;
for (const f of flows) {
  md.push(`## ${f.title}`, '');
  for (const o of f.out) {
    total++;
    if (o.kind !== 'toast' && o.len > NOTICE_MAX) over++;
    md.push(`**${o.kind === 'new' ? 'сообщение' : o.kind === 'edit' ? `правка #${o.messageId}` : o.kind === 'video' ? 'видео' : 'всплывающее'}** · ${o.len} симв.${o.kind !== 'toast' && o.len > NOTICE_MAX ? ' ⚠️' : ''}`, '', '```', visible(o.text), '```', o.buttons.length ? `Кнопки: ${o.buttons.map((b) => `[${b}]`).join(' ')}` : '', '');
  }
}
md.splice(1, 0, `Сообщений: ${total}, длиннее ${NOTICE_MAX} символов: ${over}.`, '');
writeFileSync(path.join(outDir, `${label}.md`), md.join('\n'));
console.log(JSON.stringify({ label, messages: total, over250: over, flows: flows.length }));
process.exit(0);
