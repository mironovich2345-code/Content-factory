import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { humanError, DIGEST_MAX, NOTICE_MAX, short, visibleLength } from '../src/bot/ui.js';
import { type AuditFlow, runBotAudit } from '../src/bot/uxAudit.js';
import { tmpDir } from './helpers.js';
import { mockPassedReview } from './visualQaFixture.js';

/**
 * CF-03.3.4 — упрощение Telegram-бота: правила проверяются на прогоне ВСЕХ пользовательских сценариев
 * (меню, карточка, расходы, производство, видео, замечания, ошибки, утренний пакет, идеи).
 */
let flows: AuditFlow[];
const find = (title: string) => flows.find((f) => f.title.startsWith(title))!;
const shown = (f: AuditFlow) => f.out.filter((o) => o.kind !== 'toast');

beforeAll(async () => {
  flows = await runBotAudit(path.join(tmpDir(), 'audit'), mockPassedReview);
}, 240_000);

describe('CF-03.3.4: короткие уведомления', () => {
  it('каждое обычное сообщение — до 250 символов (утренний пакет — до 600; «Подробнее» и «Сценарий» — без ограничения)', () => {
    for (const f of flows) {
      if (f.expanded) continue;
      for (const o of shown(f)) {
        const isDigest = /Темы на|ДЕМО-темы|Четыре варианта темы/.test(o.text);
        expect(o.len, `${f.title}: «${o.text.slice(0, 60)}»`).toBeLessThanOrEqual(isDigest ? DIGEST_MAX : NOTICE_MAX);
      }
    }
  });

  it('в обычных сообщениях нет технических подробностей: sha256, кадров, LUFS, номеров задач, этапов CF-xx', () => {
    for (const f of flows) {
      if (f.expanded) continue;
      for (const o of shown(f)) expect(o.text, `${f.title}`).not.toMatch(/sha256|LUFS|кадр \d+ из|задач[аи] <code>j\d|CF-0\d|Remotion|Chromium|BudgetGuard|Protocol error/);
    }
  });

  it('технические подробности доступны за «Подробнее», полный сценарий — за «Сценарий»', () => {
    const card = find('Создать мультфильм').out.find((o) => o.text.includes('Утверждаем'))!;
    expect(card.buttons).toEqual(expect.arrayContaining(['📖 Сценарий', 'ℹ️ Подробнее']));
    const expanded = find('Карточка → «Подробнее»').out.map((o) => o.text).join('\n');
    expect(expanded).toMatch(/Расходы на производство/);
    expect(expanded).toMatch(/Сценарий и раскадровка/);
    expect(expanded).toMatch(/Диалоги/);
  });
});

describe('CF-03.3.4: результат, стоимость, статус, действие', () => {
  it('карточка сценария: длительность, цена озвучки, проверка и кнопки решения', () => {
    const card = find('Создать мультфильм').out.find((o) => o.text.includes('Утверждаем'))!;
    expect(card.text).toMatch(/\d+ с · озвучка ≈ \d+,\d{2} ₽/);
    expect(card.buttons.slice(0, 2)).toEqual(['✅ Утвердить', '✏️ Доработать']);
  });

  it('подтверждение расходов сохранено: сумма, лимит дня, кнопка «Запустить за», «Отмена»', () => {
    for (const title of ['Утвердить → прогноз', 'Пакет: «Утвердить все»']) {
      const prop = find(title).out.find((o) => o.text.startsWith('🎙 Озвучка'))!;
      expect(prop.text).toMatch(/≈ <b>\d+,\d{2} ₽<\/b>/);
      expect(prop.text).toMatch(/Лимит дня \d+ ₽, сегодня потрачено \d+,\d{2} ₽/);
      expect(prop.buttons[0]).toMatch(/^▶️ Запустить за ≈ \d+,\d{2} ₽$/);
      expect(prop.buttons).toContain('Отмена');
    }
    for (const title of ['Идеи: исследование', 'Идеи: сценарии']) {
      const prop = find(title).out.at(-1)!;
      expect(prop.text).toMatch(/≈ <b>\d+,\d{2} ₽<\/b>/);
      expect(prop.buttons[0]).toMatch(/Запустить за/);
    }
  });

  it('видео: подпись — длительность и цена; решения — кнопками', () => {
    const video = find('Запустить за').out.find((o) => o.kind === 'video')!;
    expect(video.text).toMatch(/^(✅ Мультфильм готов|⚠️ Требуется доработка|⛔|🎬 Мультфильм готов)/);
    expect(video.text).toMatch(/Расходы: \d+,\d{2} ₽/);
    expect(video.buttons).toEqual(expect.arrayContaining(['✅ Утвердить', '✏️ Доработать', 'ℹ️ Подробнее']));
  });
});

describe('CF-03.3.4: прогресс в одном сообщении и без дублей', () => {
  it('один ролик: одно сообщение прогресса (правится), итог — в нём же; отдельного «готово» нет', () => {
    const f = find('Запустить за');
    const fresh = f.out.filter((o) => o.kind === 'new');
    expect(fresh).toHaveLength(1);
    const edits = f.out.filter((o) => o.kind === 'edit');
    expect(new Set(edits.map((e) => e.messageId))).toEqual(new Set([fresh[0]!.messageId]));
    expect(edits.at(-1)!.text).toMatch(/готов за .* · \d+,\d{2} ₽/);
    expect(f.out.filter((o) => o.kind === 'video')).toHaveLength(1);
  });

  it('пакет из 4 роликов: один живой прогресс на весь пакет, 4 видео, итог в том же сообщении', () => {
    const f = find('Пакет: «Утвердить все»');
    const progress = f.out.filter((o) => o.kind === 'new' && o.text.startsWith('⏳ Производство'));
    expect(progress).toHaveLength(1);
    const edits = f.out.filter((o) => o.kind === 'edit' && o.messageId === progress[0]!.messageId);
    expect(edits.length).toBeGreaterThan(3);
    expect(edits.at(-1)!.text).toMatch(/Готово 4 из 4 за .* · \d+,\d{2} ₽/);
    expect(f.out.filter((o) => o.kind === 'video')).toHaveLength(4);
    // других новых сообщений, кроме подтверждения расходов и прогресса, нет
    expect(f.out.filter((o) => o.kind === 'new').map((o) => o.text.slice(0, 12))).toEqual([expect.stringMatching(/^🎙 Озвучка/), expect.stringMatching(/^⏳ Производ/)]);
  });

  it('нет повторяющихся уведомлений: одинаковый текст не отправляется дважды подряд', () => {
    for (const f of flows) {
      const fresh = f.out.filter((o) => o.kind === 'new' || o.kind === 'video');
      for (let i = 1; i < fresh.length; i++) expect(fresh[i]!.text, f.title).not.toBe(fresh[i - 1]!.text);
    }
    // утверждение пакета не дублирует себя отдельным сообщением «Утверждено: …»
    expect(find('Пакет: «Утвердить все»').out.some((o) => o.kind === 'new' && o.text.startsWith('✅ Утверждено'))).toBe(false);
  });
});

describe('CF-03.3.4: ошибки человеческим языком', () => {
  it('сбой рендера: что случилось и что делать, кнопки «Повторить бесплатно» и «Подробнее»', () => {
    const f = find('Сбой рендера');
    const err = f.out.find((o) => o.kind === 'new' && o.text.startsWith('⚠️'))!;
    expect(err.text).toMatch(/не собран: сбой программы, которая рисует кадры\. Повтор обычно проходит\./);
    // CF-07.3.2: платный QC не называется бесплатным — ролик с озвучкой повторяется «из кеша озвучки, QC до X ₽»
    expect(err.buttons![0]).toMatch(/^🔁 Повторить сборку \(озвучка из кеша, QC до \d+\.\d{2} ₽\)$/);
    expect(err.buttons![1]).toBe('ℹ️ Подробнее');
    // повтор не присылает отдельное «снова в очереди» — сразу живой прогресс
    expect(f.out.some((o) => /снова в очереди/.test(o.text))).toBe(false);
  });

  it('словарь ошибок: бюджет, память, тайм-аут, браузер, озвучка, Telegram, диск', () => {
    expect(humanError('budget')).toMatch(/согласованная сумма.*не оплачивает/);
    expect(humanError('killed')).toMatch(/не хватило памяти/);
    expect(humanError('frame-timeout')).toMatch(/не уложилась во время/);
    expect(humanError('crash', 'Target closed')).toMatch(/рисует кадры/);
    expect(humanError('error', 'SpeechKit: UNAVAILABLE')).toMatch(/сервис озвучки/);
    expect(humanError('error', 'fetch failed')).toMatch(/Telegram/);
    expect(humanError('error', 'ENOSPC: no space left')).toMatch(/место/);
    expect(humanError('error', 'что-то странное')).toMatch(/Подробнее/);
  });
});

describe('CF-03.3.4: утренний пакет и меню', () => {
  it('утренний пакет: 4 темы с хуками, цена и кнопки утверждения', () => {
    const d = find('Редакция: утренний пакет').out.find((o) => o.kind === 'new')!;
    expect(d.text.match(/^\d\. /gm)).toHaveLength(4);
    expect(d.text).toMatch(/— .+/);
    expect(d.text).toMatch(/озвучка ≈ \d+,\d{2} ₽/);
    expect(d.buttons[0]).toBe('✅ Утвердить все');
    for (const n of [1, 2, 3, 4]) expect(d.buttons).toEqual(expect.arrayContaining([`✅ ${n}`, `📖 ${n}`, `✏️ ${n}`, `🔁 ${n}`]));
    expect(d.buttons).toContain('ℹ️ Подробнее');
  });

  it('каждый пункт меню отвечает одним коротким сообщением', () => {
    const menus = flows.filter((f) => f.title.startsWith('Меню:'));
    expect(menus).toHaveLength(8);
    for (const f of menus) {
      expect(shown(f), f.title).toHaveLength(1);
      expect(shown(f)[0]!.len, f.title).toBeLessThanOrEqual(NOTICE_MAX);
    }
  });

  it('сокращение названий и видимая длина HTML', () => {
    expect(short('Почему после ИИ у тебя больше работы, а не денег', 20)).toBe('Почему после ИИ у т…');
    expect(visibleLength('<b>«КАК»</b> &amp; ok')).toBe(10);
  });
});
