import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { CHARACTER_IDS } from '../video/characters/specs.js';
import { LOCATIONS } from '../video/locations/Locations.js';
import { PROP_TYPES } from '../video/props/Props.js';
import { KIT_DOCS } from './prompts.js';
import type { Universe } from './universe.js';

/**
 * CF-09.6: универсальный формат библиотеки мультвселенной (персонажи, предметы, локации) для будущего Universe Builder.
 * Новый клиент = один JSON-файл (`cf-universe/1`), БЕЗ изменений исходного кода. Две формы записи:
 *  - builtin: ссылка на готовый ресурс набора (риг персонажа, prop-тип, локация);
 *  - svg: собственная графика клиента (предмет/локация/персонаж-иллюстрация) в виде проверенной SVG-разметки.
 * SVG проходит строгий фильтр (белые списки тегов и атрибутов, без скриптов, ссылок, стилей и внешних ресурсов) и отображается
 * доверенным компонентом <Asset> набора; сгенерированный GPT код разметку не получает и не может её подменить.
 */
const id = z.string().regex(/^[a-z][\w-]{0,30}$/);
const label = z.string().min(1).max(80);
const desc = z.string().max(300).default('');

const SvgAsset = z.object({ kind: z.literal('svg'), svg: z.string().max(40_000), width: z.number().positive().max(1080), height: z.number().positive().max(1920) });

export const UniversePackSchema = z.object({
  schema: z.literal('cf-universe/1'),
  id,
  brief: z.string().min(10).max(300),
  criticBrief: z.string().min(5).max(200),
  /** Главный герой: id персонажа из characters. */
  hero: id,
  characters: z.array(z.object({ id, label, description: desc, tags: z.array(z.string().max(30)).max(8).default([]), kind: z.literal('builtin'), builtin: z.enum(CHARACTER_IDS as [string, ...string[]]) })).min(1).max(20),
  props: z.array(z.discriminatedUnion('kind', [
    z.object({ id, label, description: desc, tags: z.array(z.string().max(30)).max(8).default([]), kind: z.literal('builtin'), builtin: z.enum(PROP_TYPES) }),
    z.object({ id, label, description: desc, tags: z.array(z.string().max(30)).max(8).default([]) }).extend(SvgAsset.shape),
  ])).max(60).default([]),
  locations: z.array(z.discriminatedUnion('kind', [
    z.object({ id, label, description: desc, tags: z.array(z.string().max(30)).max(8).default([]), kind: z.literal('builtin'), builtin: z.enum(LOCATIONS) }),
    z.object({ id, label, description: desc, tags: z.array(z.string().max(30)).max(8).default([]) }).extend(SvgAsset.shape),
  ])).max(30).default([]),
}).superRefine((p, ctx) => {
  const seen = new Set<string>();
  for (const x of [...p.characters, ...p.props, ...p.locations]) { if (seen.has(x.id)) ctx.addIssue({ code: 'custom', message: `повторяющийся id «${x.id}»` }); seen.add(x.id); }
  if (!p.characters.some((c) => c.id === p.hero)) ctx.addIssue({ code: 'custom', message: `главный герой «${p.hero}» не описан в characters` });
  for (const a of [...p.props, ...p.locations]) if (a.kind === 'svg') { const e = svgProblems(a.svg); if (e) ctx.addIssue({ code: 'custom', message: `SVG «${a.id}»: ${e}` }); }
});
export type UniversePack = z.infer<typeof UniversePackSchema>;

const TAGS = new Set(['g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath']);
const ATTRS = new Set(['id', 'd', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'points', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'fill-opacity', 'stroke-opacity', 'transform', 'offset', 'stop-color', 'stop-opacity', 'gradientUnits', 'gradientTransform', 'clip-path', 'font-size', 'font-weight', 'font-family', 'text-anchor', 'fill-rule', 'clip-rule', 'dx', 'dy']);

/** Возвращает описание нарушения или undefined, если разметка допустима. */
export function svgProblems(svg: string): string | undefined {
  if (/<!|<\?|&(?!amp;|lt;|gt;|quot;|apos;|#\d+;)/.test(svg)) return 'комментарии, инструкции и сущности запрещены';
  const tag = /<\/?([A-Za-z][\w:-]*)([^<>]*?)(\/?)>/g;
  let rest = svg, m: RegExpExecArray | null;
  let n = 0;
  while ((m = tag.exec(svg))) {
    n++;
    if (!TAGS.has(m[1]!)) return `тег <${m[1]}> не разрешён`;
    const attrs = m[2]!;
    const stripped = attrs.replace(/\s+([\w:-]+)\s*=\s*("[^"]*"|'[^']*')/g, (_a, name: string, val: string) => {
      if (!ATTRS.has(name)) { rest = `bad:${name}`; return ''; }
      if (/url\(\s*(?!#)|javascript:|data:|https?:|\/\/|expression\(/i.test(val)) { rest = `bad:значение ${name}`; return ''; }
      return '';
    });
    if (rest.startsWith('bad:')) return `атрибут ${rest.slice(4)} не разрешён`;
    if (stripped.trim()) return `недопустимая запись атрибутов в <${m[1]}>`;
  }
  if (!n) return 'нет элементов';
  const plain = svg.replace(/<[^>]*>/g, '');
  if (/[<>]/.test(plain)) return 'неправильная разметка';
  return undefined;
}

export const loadPack = (file: string): UniversePack => UniversePackSchema.parse(JSON.parse(readFileSync(file, 'utf8')));

/** Документация библиотеки для GPT: какие id доступны и как их использовать. Подставляется в kitDocs. */
export function packDocs(p: UniversePack): string {
  const hero = p.characters.find((c) => c.id === p.hero)!;
  return [
    `\n## Библиотека вселенной «${p.id}» (используй ТОЛЬКО эти ресурсы)`,
    `Персонажи (<Gennady character="id builtin">): ${p.characters.map((c) => `${c.label} — character="${c.builtin}"${c.id === p.hero ? ' [главный герой]' : ''}${c.description ? ` (${c.description})` : ''}`).join('; ')}.`,
    `Предметы: ${p.props.length ? p.props.map((a) => (a.kind === 'builtin' ? `${a.label} — <Prop type="${a.builtin}" …/>` : `${a.label} — <Asset id="${a.id}" x y scale rotate opacity /> (${a.width}×${a.height})`) + (a.description ? ` (${a.description})` : '')).join('; ') : 'только из набора'}.`,
    `Локации: ${p.locations.length ? p.locations.map((a) => (a.kind === 'builtin' ? `${a.label} — <Location id="${a.builtin}" />` : `${a.label} — <Asset id="${a.id}" x={0} y={0} />`)).join('; ') : 'только из набора'}.`,
    '<Asset id x y scale rotate opacity /> — собственная графика вселенной (x,y — левый верхний угол; для предметов используй центр основания через собственные смещения).',
    `Главный герой: ${hero.label}.`,
  ].join('\n');
}

export function universeFromPack(p: UniversePack): Universe {
  return { id: p.id, brief: p.brief, criticBrief: p.criticBrief, kitHero: `Gennady (главный герой «${p.characters.find((c) => c.id === p.hero)!.label}»)`, kitDocs: KIT_DOCS + packDocs(p), kitModule: 'src/gptnative/kit.tsx' };
}

/** SVG-ресурсы пакета, встраиваемые в сцену для <Asset>: id → разметка и размеры. Разметка уже прошла фильтр. */
export function assetsOf(p: UniversePack): Record<string, { svg: string; width: number; height: number }> {
  return Object.fromEntries([...p.props, ...p.locations].flatMap((a) => (a.kind === 'svg' ? [[a.id, { svg: a.svg, width: a.width, height: a.height }]] : [])));
}
