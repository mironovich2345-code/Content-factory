import { loadExpertScript } from '../../bot/catalog.js';
import { ExpertScript } from '../../expert/script.js';

/** GENNADY 3.1: эталон «ИИ: больше работы, а не денег» с гиперболами и комедийными переходами (демо для согласования). */
const GAGS: Record<string, { gags: Record<string, unknown>[]; transitionIn?: string }> = {
  'more-work': { gags: [{ type: 'giantStack', cue: 'больше работы', d: 2.2, x: 800, y: 1760, scale: 0.8, text: 'РАБОТА' }] },
  'meet-gennady': { gags: [{ type: 'giantClock', cue: 'три часа', d: 1.6, x: 860, y: 760, scale: 0.42 }, { type: 'inflateHead', cue: 'Теперь', d: 1.5, actor: 'gennady' }] },
  'three-more': { transitionIn: 'smash', gags: [{ type: 'giantDrop', cue: 'три отчёта', d: 1.8, x: 800, y: 1760, scale: 0.75, object: 'documents' }, { type: 'jawDrop', cue: 'три отчёта+0.35', d: 1.4, actor: 'gennady' }] },
  'what-to-do': { gags: [{ type: 'bigBulb', cue: 'делать', d: 1.3, actor: 'gennady' }] },
  conclusion: { gags: [{ type: 'wingedMoney', cue: 'зарплаты', d: 1.6, actor: 'gennady' }] },
  'fourth-report': { transitionIn: 'whip', gags: [{ type: 'weight', cue: 'четвёртого', d: 1.8, actor: 'gennady', text: 'ОТЧЁТ №4' }, { type: 'steam', cue: 'отчёта', d: 1.2, actor: 'gennady' }] },
};

export function withDemoGags() {
  const base = loadExpertScript('ai-more-work');
  return ExpertScript.parse({
    ...base,
    segments: base.segments.map((s) => {
      const g = GAGS[s.id];
      if (!g) return s;
      return { ...s, visual: { ...s.visual, gags: [...((s.visual.gags as unknown[]) ?? []), ...g.gags], ...(g.transitionIn ? { transitionIn: g.transitionIn } : {}) } };
    }),
  });
}

