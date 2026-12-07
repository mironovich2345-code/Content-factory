import { z } from 'zod';
import { applyShot, SHOTS, type RawScene } from '../expert/director.js';
import { repairSemanticSync, semanticSyncProblems } from '../expert/semantic.js';
import { sceneAt } from './reworkPlan.js';
import { repairVisualLayout, visualLayoutProblems } from '../qc/visualLayout.js';
import type { QcIssue } from '../qc/types.js';
import { EMOTIONS } from '../video/rig/emotions.js';
import { POSES } from '../video/rig/poses.js';
import { BLOCK_TYPES, parseEpisode, type EpisodeT } from '../video/engine/schema.js';
import { checkEpisode } from '../video/engine/validate.js';

/**
 * CF-07.3: «редактор раскадровки» — отдельный шаг GPT, который получает конкретные замечания QC (сцена, таймкод,
 * строка речи, кадр) и возвращает СТРУКТУРИРОВАННЫЕ правки визуального слоя. Правки проверяются схемой и валидаторами
 * движка; применяются только подтверждённые, только в проблемных сценах, на копии эпизода (исходная версия цела).
 * Речь, озвучка и тайминг реплик не меняются — повторного синтеза нет. Две попытки, затем блокировка с причиной.
 */

export const MAX_EDIT_ATTEMPTS = 2;

const Scene = z.string().min(1).max(80);
export const EditOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('replaceText'), scene: Scene, block: z.string(), item: z.number().int().min(0).optional(), text: z.string().min(1).max(120) }),
  z.object({ op: z.literal('bindItem'), scene: Scene, block: z.string(), item: z.number().int().min(0), phrase: z.string().min(2).max(120) }),
  z.object({ op: z.literal('setBlockType'), scene: Scene, block: z.string(), type: z.enum(BLOCK_TYPES) }),
  z.object({ op: z.literal('setReaction'), scene: Scene, actor: z.string(), at: z.number().min(0).max(120), emotion: z.enum(EMOTIONS).optional(), pose: z.enum(POSES).optional(), mark: z.string().max(4).optional() }),
  z.object({ op: z.literal('setShot'), scene: Scene, shot: z.enum(SHOTS) }),
]);
export const EditPlan = z.object({ edits: z.array(EditOp).max(24) });
export type EditOpT = z.infer<typeof EditOp>;

export interface Remark {
  sceneId: string;
  at?: number;
  problem: string;
  fix: string;
  /** Реплика, звучащая в этот момент (чтобы редактор видел речь, а не только картинку). */
  line?: string;
}

/** Замечания QC → задания редактору: сцена по таймкоду и звучащая реплика. */
export function remarksFromIssues(episode: EpisodeT, issues: readonly QcIssue[]): Remark[] {
  const out: Remark[] = [];
  for (const i of issues) {
    if (i.severity !== 'critical' && i.severity !== 'major') continue;
    if (i.area === 'script') continue;
    const sceneId = i.at !== undefined ? sceneAt(episode, i.at) : undefined;
    if (!sceneId) continue;
    const scene = episode.scenes.find((s) => s.id === sceneId)!;
    const start = episode.scenes.slice(0, episode.scenes.indexOf(scene)).reduce((a, s) => a + s.duration, 0);
    const local = (i.at ?? 0) - start;
    const line = scene.lines.find((l) => local >= l.t - 0.05 && local <= l.t + l.d + 0.05)?.text ?? scene.lines[0]?.text;
    out.push({ sceneId, ...(i.at !== undefined ? { at: i.at } : {}), problem: i.problem, fix: i.fix, ...(line ? { line } : {}) });
  }
  return out;
}

export interface EditorInput {
  episode: EpisodeT;
  remarks: Remark[];
  /** Описание сцен, доступных для правки: графика, реплики, времена. */
  scenes: unknown[];
  attempt: number;
  /** Реальные кадры проблемных сцен из видео (data URL JPEG) — редактор видит картинку, а не только описание. */
  images?: string[];
  /** Ошибки предыдущей попытки (для исправления). */
  feedback?: string[];
}
export interface VisualEditor {
  propose(input: EditorInput): Promise<{ edits: unknown; costRub?: number }>;
}

const sceneBrief = (s: EpisodeT['scenes'][number]) => ({
  id: s.id,
  duration: s.duration,
  lines: s.lines.map((l) => ({ t: l.t, text: l.text })),
  blocks: s.blocks.map((b) => ({ id: b.id, type: b.type, t: b.t, items: b.items.map((it, index) => ({ index, t: it.t, text: it.text })) })),
  actors: s.actors.map((a) => ({ ref: a.ref, keys: a.track.length })),
});

export interface EditResult {
  episode: EpisodeT;
  applied: string[];
  rejected: string[];
  attempts: number;
  costRub: number;
  /** Исходная версия без изменений. */
  original: EpisodeT;
  ok: boolean;
}

const speechOf = (e: EpisodeT) => JSON.stringify(e.scenes.map((s) => s.lines.map((l) => [l.actor, l.text, l.t, l.d])));

/** Применяет подтверждённые правки к копии. Возвращает новый эпизод, принятые и отклонённые с причиной. */
export function applyEdits(episode: EpisodeT, edits: readonly EditOpT[], allowedScenes: readonly string[]): { episode: EpisodeT; applied: string[]; rejected: string[] } {
  let cur = structuredClone(episode);
  const applied: string[] = [];
  const rejected: string[] = [];
  const baseErrors = new Set([...checkEpisode(episode).errors, ...semanticSyncProblems(episode)]);
  for (const e of edits) {
    const label = `${e.op} ${e.scene}${'block' in e ? '/' + e.block : ''}`;
    if (!allowedScenes.includes(e.scene)) {
      rejected.push(`${label}: сцена не входит в замечания QC`);
      continue;
    }
    const next = structuredClone(cur);
    const sc = next.scenes.find((s) => s.id === e.scene);
    if (!sc) {
      rejected.push(`${label}: нет такой сцены`);
      continue;
    }
    const block = 'block' in e ? sc.blocks.find((b) => b.id === e.block) : undefined;
    if ('block' in e && !block) {
      rejected.push(`${label}: нет такого блока`);
      continue;
    }
    try {
      switch (e.op) {
        case 'replaceText': {
          if (e.item === undefined) {
            if (block!.text !== undefined) block!.text = e.text;
            else if (block!.title !== undefined) block!.title = e.text;
            else throw new Error('у блока нет текста');
          } else {
            const it = block!.items[e.item];
            if (!it) throw new Error('нет такого пункта');
            it.text = e.text;
          }
          break;
        }
        case 'bindItem': {
          const it = block!.items[e.item];
          if (!it) throw new Error('нет такого пункта');
          const words = e.phrase.toLowerCase();
          let hit: number | undefined;
          for (const l of sc.lines) {
            const idx = l.text.toLowerCase().indexOf(words);
            if (idx >= 0) {
              hit = l.t + (idx / Math.max(1, l.text.length)) * l.d;
              break;
            }
          }
          if (hit === undefined) throw new Error('фразы нет в речи сцены');
          it.t = Math.round(Math.max(block!.t + 0.05, Math.min(sc.duration - 0.4, hit - 0.05)) * 1000) / 1000;
          break;
        }
        case 'setBlockType':
          block!.type = e.type;
          break;
        case 'setReaction': {
          const a = sc.actors.find((x) => x.ref === e.actor);
          if (!a) throw new Error('нет такого героя');
          a.track.push({ t: e.at, ...(e.emotion ? { emotion: e.emotion } : {}), ...(e.pose ? { pose: e.pose } : {}), ...(e.mark ? { mark: e.mark } : {}) } as never);
          a.track.sort((x, y) => x.t - y.t);
          break;
        }
        case 'setShot': {
          const lead = next.narrator ?? next.cast[0]!.id;
          const shaped = applyShot(sc as unknown as RawScene, e.shot, lead) as unknown as typeof sc;
          next.scenes[next.scenes.indexOf(sc)] = shaped;
          break;
        }
      }
      let parsed = parseEpisode(next);
      parsed = repairVisualLayout(parsed);
      if (speechOf(parsed) !== speechOf(episode)) throw new Error('правка меняет речь');
      const fresh = [...checkEpisode(parsed).errors, ...semanticSyncProblems(parsed), ...visualLayoutProblems(parsed, { geometryOnly: true })].filter((p) => !baseErrors.has(p) && p.startsWith(`${e.scene}:`));
      if (fresh.length) throw new Error(`новые ошибки: ${fresh[0]}`);
      cur = parsed;
      applied.push(label);
    } catch (err) {
      rejected.push(`${label}: ${(err as Error).message.slice(0, 160)}`);
    }
  }
  return { episode: cur, applied, rejected };
}

/**
 * Автодоработка: до двух попыток. Каждая — запрос редактору, проверка, применение. Детерминированная привязка
 * пунктов к речи (repairSemanticSync) выполняется всегда — она бесплатна и не меняет текст.
 */
export async function runVisualRework(o: {
  episode: EpisodeT;
  remarks: Remark[];
  editor: VisualEditor;
  maxAttempts?: number;
  images?: string[];
  /** Согласованная смета правок, ₽: следующая попытка не начинается, если она не укладывается. */
  budgetRub?: number;
  /** Оценка одной попытки, ₽ (с учётом изображений). */
  attemptRub?: number;
  /** Аварийная остановка / отмена: проверяется до и после каждого запроса. */
  shouldStop?: () => boolean;
}): Promise<EditResult & { stopped?: string }> {
  const original = structuredClone(o.episode);
  const scenes = [...new Set(o.remarks.map((r) => r.sceneId))];
  let cur = repairSemanticSync(o.episode).episode;
  const applied: string[] = [];
  let rejected: string[] = [];
  let cost = 0;
  let attempts = 0;
  let feedback: string[] | undefined;
  let stopped: string | undefined;
  for (; attempts < (o.maxAttempts ?? MAX_EDIT_ATTEMPTS); ) {
    if (o.shouldStop?.()) {
      stopped = 'аварийная остановка';
      break;
    }
    if (o.budgetRub !== undefined && cost + (o.attemptRub ?? 0) > o.budgetRub + 1e-9) {
      stopped = `следующая попытка (${(o.attemptRub ?? 0).toFixed(2)} ₽) не укладывается в согласованную смету ${o.budgetRub.toFixed(2)} ₽`;
      break;
    }
    attempts += 1;
    const res = await o.editor.propose({ episode: cur, remarks: o.remarks, scenes: cur.scenes.filter((s) => scenes.includes(s.id)).map(sceneBrief), attempt: attempts, ...(o.images?.length ? { images: o.images } : {}), ...(feedback ? { feedback } : {}) });
    cost += res.costRub ?? 0;
    if (o.shouldStop?.()) {
      stopped = 'аварийная остановка';
      break;
    }
    const plan = EditPlan.safeParse(Array.isArray(res.edits) ? { edits: res.edits } : res.edits);
    if (!plan.success) {
      feedback = [`ответ не соответствует схеме: ${plan.error.issues[0]?.message ?? 'ошибка'}`];
      rejected = feedback;
      continue;
    }
    const r = applyEdits(cur, plan.data.edits, scenes);
    rejected = r.rejected;
    if (r.applied.length) {
      cur = r.episode;
      applied.push(...r.applied);
      break;
    }
    feedback = r.rejected.length ? r.rejected : ['правок не предложено'];
  }
  return { episode: cur, applied, rejected, attempts, costRub: cost, original, ok: applied.length > 0, ...(stopped ? { stopped } : {}) };
}


const FLAT = {
  type: 'object',
  additionalProperties: false,
  required: ['edits'],
  properties: {
    edits: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['op', 'scene', 'block', 'item', 'text', 'phrase', 'type', 'actor', 'at', 'emotion', 'pose', 'mark', 'shot'],
        properties: {
          op: { type: 'string', enum: ['replaceText', 'bindItem', 'setBlockType', 'setReaction', 'setShot'] },
          scene: { type: 'string' },
          block: { type: ['string', 'null'] },
          item: { type: ['integer', 'null'] },
          text: { type: ['string', 'null'] },
          phrase: { type: ['string', 'null'] },
          type: { type: ['string', 'null'], enum: [...BLOCK_TYPES, null] },
          actor: { type: ['string', 'null'] },
          at: { type: ['number', 'null'] },
          emotion: { type: ['string', 'null'], enum: [...EMOTIONS, null] },
          pose: { type: ['string', 'null'], enum: [...POSES, null] },
          mark: { type: ['string', 'null'] },
          shot: { type: ['string', 'null'], enum: [...SHOTS, null] },
        },
      },
    },
  },
} as const;

const INSTRUCTIONS = `Ты — редактор раскадровки короткого мультфильма-ролика. Тебе дают замечания контроля качества (сцена, таймкод, звучащая реплика)
и описание сцен. Верни ТОЛЬКО правки визуального слоя в заданной схеме. Речь и озвучку менять нельзя.
Допустимо: заменить экранный текст (replaceText), привязать пункт к фразе речи (bindItem), сменить тип графики (setBlockType),
добавить реакцию героя (setReaction: эмоция/поза/значок в момент at), сменить кадр сцены (setShot). Пункт графики должен появляться,
когда звучат его слова. Не трогай сцены, которых нет в замечаниях. Неиспользуемые поля — null.`;

/** Реализация редактора на GPT (модель QC_*; платный запрос — только по явному решению владельца, через бюджетный шлюз). */
export class OpenAiVisualEditor implements VisualEditor {
  constructor(
    private readonly openai: Pick<import('../adapters/openai.js').OpenAiAdapter, 'generate'>,
    private readonly o: { videoId?: string; maxOutputTokens?: number; images?: string[] } = {},
  ) {}
  async propose(input: EditorInput): Promise<{ edits: unknown; costRub?: number }> {
    const r = await this.openai.generate({
      instructions: INSTRUCTIONS,
      input: JSON.stringify({ remarks: input.remarks, scenes: input.scenes, attempt: input.attempt, ...(input.feedback ? { previousErrors: input.feedback } : {}) }),
      allowPaid: true,
      jsonSchema: { name: 'visual_edits', schema: FLAT as unknown as Record<string, unknown> },
      maxOutputTokens: this.o.maxOutputTokens ?? 4096,
      operation: 'visual.edit',
      task: 'qc',
      ...(this.o.videoId ? { videoId: this.o.videoId } : {}),
      ...((input.images ?? this.o.images)?.length ? { images: input.images ?? this.o.images } : {}),
      ...(input.attempt > 1 ? { allowDuplicate: true } : {}),
    });
    const raw = JSON.parse(r.text) as { edits: Record<string, unknown>[] };
    // null → поле отсутствует (универсальная схема модели → строгая схема движка)
    const edits = (raw.edits ?? []).map((e) => Object.fromEntries(Object.entries(e).filter(([, v]) => v !== null)));
    return { edits, costRub: r.costRub };
  }
}

/** Кадры проблемных сцен из готового видео (по таймкодам замечаний; не более max) → data URL для редактора. */
export async function remarkFrames(o: { file: string; remarks: readonly Remark[]; dir: string; max?: number }): Promise<string[]> {
  const { extractFrames, jpegDataUrl } = await import('../qc/frames.js');
  const times = [...new Set(o.remarks.filter((r) => r.at !== undefined).map((r) => Math.round(r.at! * 10) / 10))].slice(0, o.max ?? 4).map((t) => ({ t, reason: 'замечание QC' }));
  if (!times.length) return [];
  const frames = await extractFrames(o.file, times, o.dir);
  return frames.map(jpegDataUrl);
}
