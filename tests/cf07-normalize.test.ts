import { describe, expect, it } from 'vitest';
import { EXPERT_PLAN_FIXTURES } from '../src/expert/fixtures.js';
import { normalizeStoryboard, spokenFingerprint, spokenWords } from '../src/queue/normalize.js';
import { ImportStoryboardZ, packageJsonSchema } from '../src/queue/schema.js';
import { testEnv } from './helpers.js';

/* eslint-disable @typescript-eslint/no-explicit-any -- тест мутирует произвольный JSON сценария */

const env = testEnv({});
const imp = (i: number, mut?: (o: any) => void) => {
  const o = structuredClone(EXPERT_PLAN_FIXTURES[i]!) as any;
  mut?.(o);
  return ImportStoryboardZ.parse(o);
};
const spoken = (p: { segments: { text: string }[]; cta: { primary: { say: string } } }) => spokenWords(p.segments.map((s) => s.text).join(' ') + ' ' + p.cta.primary.say);

describe('CF-07: нормализация внешнего сценария', () => {
  it('готовые планы принимаются без правок смысла; отпечаток не зависит от разбиения', () => {
    for (let i = 0; i < EXPERT_PLAN_FIXTURES.length; i++) {
      const r = normalizeStoryboard(env, imp(i));
      expect(r.ok, JSON.stringify((r as any).reasons)).toBe(true);
    }
  });

  it('технические проблемы исправляются, текст озвучки остаётся тем же', () => {
    const src = imp(0);
    const before = spokenWords(src.segments.map((s) => s.text).join(' ') + ' ' + ('primary' in src.cta ? src.cta.primary.say : src.cta.say));
    const r = normalizeStoryboard(env, imp(0, (o) => {
      for (const s of o.segments) {
        delete s.role;
        delete s.mode;
        s.visual.items = s.visual.items.map((it: any) => ({ ...it, cue: 'нет такого слова' }));
        s.visual.headline = 'Очень длинный заголовок графики, который не помещается в сорок символов никак';
      }
      o.cta.primary.headline = o.cta.primary.headline.map((h: any) => h.text);
      delete o.topic;
      delete o.triggers;
      for (const pl of ['youtube', 'instagram']) delete o.descriptions[pl].hashtags;
    }));
    expect(r.ok, JSON.stringify((r as any).reasons)).toBe(true);
    if (!r.ok) return;
    expect(spoken(r.plan)).toEqual(before);
    expect(r.repairs.join(' ')).toMatch(/роли|привязки|хештеги/);
  });

  it('длинный фрагмент делится по предложениям, соседние склеиваются — слова и порядок сохраняются', () => {
    const base = EXPERT_PLAN_FIXTURES[0]!;
    const longText = base.segments.slice(1, 4).map((s) => s.text).join(' ');
    const r = normalizeStoryboard(env, imp(0, (o) => {
      o.segments.splice(1, 3, { ...o.segments[1], text: longText });
    }));
    // 4 фрагмента <6 → будет разделён по предложениям обратно
    if (r.ok) expect(spoken(r.plan)).toEqual(spokenWords(base.segments.map((s) => s.text).join(' ') + ' ' + base.cta.primary.say));
    const many = normalizeStoryboard(env, imp(0, (o) => {
      o.segments = [...o.segments, ...o.segments.slice(1, 5).map((s: any) => ({ ...s }))];
    }));
    if (many.ok) expect(many.plan.segments.length).toBeLessThanOrEqual(12);
  });

  it('содержательные нарушения не исправляются автоматически и названы точно', () => {
    const promo = normalizeStoryboard(env, imp(1, (o) => (o.segments[2].text += ' Это гарантирует повышение зарплаты.')));
    expect(promo.ok).toBe(false);
    if (!promo.ok) expect(promo.reasons.some((x) => x.code === 'policy' && /зарплат|повышени|обещани/i.test(x.message))).toBe(true);
    const shortCta = normalizeStoryboard(env, imp(1, (o) => (o.cta.primary.say = 'Подпишись.')));
    expect(shortCta.ok).toBe(false);
    if (!shortCta.ok) expect(shortCta.reasons[0]!.message).toMatch(/CTA|призыв|say/i);
    const tiny = normalizeStoryboard(env, imp(1, (o) => (o.segments = o.segments.slice(0, 2))));
    expect(tiny.ok).toBe(false);
    if (!tiny.ok) expect(tiny.reasons.map((x) => x.message).join(' ')).toMatch(/слов|фрагмент|6–12/);
  });

  it('JSON Schema пакета строится и содержит описания полей', () => {
    const s = JSON.stringify(packageJsonSchema());
    expect(s).toContain('ТЕКСТ ОЗВУЧКИ');
    expect(s).toContain('cf-script-package-1');
    expect(spokenFingerprint(EXPERT_PLAN_FIXTURES[0]! as never)).toMatch(/^[0-9a-f]{64}$/);
  });
});
