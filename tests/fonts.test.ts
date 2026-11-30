import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CTA_NEUTRAL, CTA_STANDARD } from '../src/video/engine/cta.js';
import { checkEpisode } from '../src/video/engine/validate.js';
import { inEmbeddedFont } from '../src/video/style/fonts.js';

describe('встроенный шрифт покрывает все тексты роликов (CF-03.1.1)', () => {
  it('знак минус, тире, кавычки-ёлочки и многоточие — во встроенном Montserrat', () => {
    for (const ch of ['−', '—', '–', '«', '»', '…', '№', '₽', 'Ё', 'ё', '%', '+']) expect(inEmbeddedFont(ch), ch).toBe(true);
    expect(inEmbeddedFont('→')).toBe(false);
    expect(inEmbeddedFont('😀')).toBe(false);
  });

  it('тексты CTA рисуются встроенным шрифтом', () => {
    for (const ch of CTA_STANDARD('КАК') + CTA_NEUTRAL) expect(inEmbeddedFont(ch), ch).toBe(true);
  });

  it('все эпизоды проходят проверку символов', () => {
    const dir = path.join(import.meta.dirname, '..', 'src', 'video', 'episodes');
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      const r = checkEpisode(JSON.parse(readFileSync(path.join(dir, f), 'utf8')));
      expect(r.errors.filter((e) => e.includes('шрифта')), f).toEqual([]);
    }
  });

  it('валидатор отклоняет символ, которого нет во встроенном шрифте', () => {
    const ep = JSON.parse(readFileSync(path.join(import.meta.dirname, '..', 'src', 'video', 'episodes', 'tasks-200.json'), 'utf8'));
    ep.scenes[0].lines[0].text = 'Задачи → вверх';
    const r = checkEpisode(ep);
    expect(r.ok).toBe(false);
    expect(r.errors.join()).toContain('U+2192');
  });
});
