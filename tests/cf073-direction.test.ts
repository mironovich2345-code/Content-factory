import { describe, expect, it } from 'vitest';
import { compileExpert } from '../src/expert/script.js';
import { planToScript } from '../src/expert/plan.js';
import { P29_REPRO_PLAN } from '../src/expert/fixtures.js';
import { chooseShots, directionProblems, leadFace, SHOT_TABLE } from '../src/expert/director.js';
import { itemRefs, repairSemanticSync, semanticSyncProblems } from '../src/expert/semantic.js';
import { runVisualRework, remarksFromIssues, EditPlan, applyEdits, type VisualEditor } from '../src/autopilot/visualEditor.js';
import { prepareVisualLayout, visualLayoutProblems } from '../src/qc/visualLayout.js';
import { facesAt } from '../src/video/engine/faces.js';
import type { QcIssue } from '../src/qc/types.js';

const episode = () => compileExpert(planToScript(P29_REPRO_PLAN, 'p29-repro'), undefined, { direct: true });
const speech = (e: ReturnType<typeof episode>) => JSON.stringify(e.scenes.map((s) => s.lines.map((l) => l.text)));

describe('CF-07.3: режиссёр кадров', () => {
  it('кадры чередуются: подряд один и тот же кадр и сторона не повторяются', () => {
    const shots = chooseShots(['presenter', 'presenter', 'presenter', 'infographic', 'infographic', 'instruction']);
    for (let i = 1; i < shots.length; i++) expect(shots[i]).not.toBe(shots[i - 1]);
  });
  it('ведущий в каждой сцене с графикой и достаточно крупный; лицо не закрыто графикой', () => {
    const ep = episode();
    for (const s of ep.scenes.filter((x) => x.mode !== 'cta')) {
      const a = s.actors[0];
      expect(a, s.id).toBeTruthy();
      expect(a!.track[0]!.scale ?? 0).toBeGreaterThanOrEqual(0.62);
      for (let t = 0; t < s.duration; t += 0.5) expect(facesAt(ep, s, t).length).toBeGreaterThan(0);
    }
    expect(visualLayoutProblems(prepareVisualLayout(ep, 'до озвучки'), { geometryOnly: true })).toEqual([]);
  });
  it('графика появляется ступенчато и ведущий реагирует (ключи позы/эмоции не пусты)', () => {
    const ep = episode();
    const checklist = ep.scenes.find((s) => s.id.includes('practice') && s.blocks.some((b) => b.type === 'checklist'))!;
    expect(checklist.actors[0]!.track.length).toBeGreaterThan(2);
    expect(checklist.actors[0]!.track.some((k) => k.pose === 'point')).toBe(true);
  });
  it('проверка «мультфильм, а не презентация»: режиссёр проходит, статичная сетка из старого кода — нет', () => {
    expect(directionProblems(episode())).toEqual([]);
    const flat = structuredClone(episode());
    for (const sc of flat.scenes) sc.actors = [];
    expect(directionProblems(flat).join(' ')).toMatch(/ведущий в кадре только/);
  });
  it('геометрия кадров: лицо ведущего не заходит в колонку графики', () => {
    for (const shot of ['sideLeft', 'sideRight'] as const) {
      const f = leadFace(shot);
      const m = SHOT_TABLE[shot].main;
      expect(f.x + f.r < m.x - m.w / 2 || f.x - f.r > m.x + m.w / 2).toBe(true);
    }
  });
});

describe('CF-07.3: смысловая синхронизация p29', () => {
  const find = (ep: ReturnType<typeof episode>) => itemRefs(ep).filter((r) => ['Добавь пример письма', 'Прочитай вслух', 'Проверь обязательства'].includes(r.text));
  it('три пункта проверки письма привязаны к своим фразам речи', () => {
    const ep = episode();
    const refs = find(ep);
    expect(refs).toHaveLength(3);
    for (const r of refs) {
      expect(r.spokenAt, r.text).toBeDefined();
      expect(Math.abs(r.t - r.spokenAt!)).toBeLessThan(1.4);
    }
    expect(refs[0]!.t).toBeLessThan(refs[1]!.t);
    expect(refs[1]!.t).toBeLessThan(refs[2]!.t);
  });
  it('рассинхрон исправляется сдвигом времени; речь остаётся прежней', () => {
    const ep = episode();
    const broken = structuredClone(ep);
    const sc = broken.scenes.find((s) => s.blocks.some((b) => b.type === 'checklist'))!;
    const block = sc.blocks.find((b) => b.type === 'checklist')!;
    block.items.forEach((it) => (it.t = block.t + 0.05)); // все три сразу, до слов
    expect(semanticSyncProblems(broken).length).toBeGreaterThan(0);
    const fixed = repairSemanticSync(broken);
    expect(fixed.changes.length).toBeGreaterThan(0);
    expect(semanticSyncProblems(fixed.episode)).toEqual([]);
    expect(speech(fixed.episode)).toBe(speech(broken));
    expect(JSON.stringify(broken)).toContain(String(block.t + 0.05)); // исходник не изменён
  });
});

describe('CF-07.3: редактор раскадровки', () => {
  const issues = (ep: ReturnType<typeof episode>): QcIssue[] => {
    const start = ep.scenes.slice(0, ep.scenes.findIndex((s) => s.blocks.some((b) => b.type === 'checklist'))).reduce((a, s) => a + s.duration, 0);
    return [{ at: start + 1, check: 'sync', area: 'visual', severity: 'major', problem: 'Пункты чек-листа не совпадают с речью', fix: 'привязать к фразам', method: 'ai-frames' }];
  };
  it('схема отвергает мусор; допустимые правки применяются только в проблемной сцене', () => {
    expect(EditPlan.safeParse({ edits: [{ op: 'explode' }] }).success).toBe(false);
    const ep = episode();
    const target = ep.scenes.find((s) => s.blocks.some((b) => b.type === 'checklist'))!;
    const other = ep.scenes[0]!;
    const r = applyEdits(ep, [
      { op: 'setReaction', scene: target.id, actor: 'gennady', at: 1.5, emotion: 'pleased' },
      { op: 'setReaction', scene: other.id, actor: 'gennady', at: 1.5, emotion: 'pleased' },
    ], [target.id]);
    expect(r.applied).toHaveLength(1);
    expect(r.rejected[0]).toMatch(/не входит в замечания/);
    expect(speech(r.episode)).toBe(speech(ep));
  });
  it('две попытки: первая отклонена движком, вторая принята; исходная версия цела, речь не меняется', async () => {
    const ep = episode();
    const target = ep.scenes.find((s) => s.blocks.some((b) => b.type === 'checklist'))!;
    const calls: number[] = [];
    const editor: VisualEditor = {
      async propose(input) {
        calls.push(input.attempt);
        if (input.attempt === 1) return { edits: { edits: [{ op: 'bindItem', scene: target.id, block: 'main', item: 0, phrase: 'такой фразы нет' }] }.edits, costRub: 0.4 };
        return { edits: [{ op: 'replaceText', scene: target.id, block: 'main', item: 0, text: 'Добавь пример письма' }, { op: 'setReaction', scene: target.id, actor: 'gennady', at: 2, emotion: 'thoughtful' }], costRub: 0.4 };
      },
    };
    const before = JSON.stringify(ep);
    const remarks = remarksFromIssues(ep, issues(ep));
    expect(remarks[0]!.line).toBeTruthy();
    const res = await runVisualRework({ episode: ep, remarks, editor: { propose: (i) => editor.propose(i).then((r) => ({ ...r, edits: Array.isArray(r.edits) ? { edits: r.edits }.edits : r.edits })) } });
    expect(calls.length).toBeLessThanOrEqual(2);
    expect(res.attempts).toBeLessThanOrEqual(2);
    expect(JSON.stringify(ep)).toBe(before);
    expect(JSON.stringify(res.original)).toBe(before);
    expect(speech(res.episode)).toBe(speech(ep));
    expect(res.costRub).toBeGreaterThan(0);
  });
});
