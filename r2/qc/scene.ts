import { LayerSchema, pose, layout, type Layer, type Item } from '../mg/model.js';
import { accents, sceneStyle } from '../mg/presets.js';
import { issue, type Finding, type Settings } from './config.js';
import { preflight } from '../mg/preflight.js';
import { RasterError } from '../mg/raster.js';

export interface Mark {
  time: number;
  label: string;
}
type Box = { id: string; x: number; y: number; w: number; h: number; group: number };
type Rect = Pick<Box, 'x' | 'y' | 'w' | 'h'>;
function overlap(a: Rect, b: Rect) {
  const x = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const y = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return (Math.max(0, x) * Math.max(0, y)) / Math.min(a.w * a.h, b.w * b.h);
}
function geometry(layer: Layer, c: Settings, issues: Finding[]) {
  const groups = new Map<string, number>();
  layer.motion?.scenes.forEach((s, i) => s.items.forEach((id) => groups.set(id, i)));
  const safe = layer.safe ?? { x: 0, top: 0, bottom: 0 };
  const hits = new Map<string, { id: string; other?: string; first: number; last: number }>();
  function record(id: string, t: number, other?: string) {
    const key = id + ':' + (other ?? '');
    const h = hits.get(key);
    if (h) h.last = t;
    else hits.set(key, { id, other, first: t, last: t });
  }
  // Sample the continuous layout, before intentional cuts, clipping and viewport scroll.
  const hasDrag = layer.cursor?.events.some((e) => e.action === 'drag');
  const hz = Math.min(c.fps, 10, 6000 / layer.duration);
  for (let i = 0; i < layer.duration * hz; i++) {
    const t = i / hz;
    const movement = hasDrag ? layout(layer, t) : undefined;
    const boxes: Box[] = [];
    for (const n of layer.items) {
      if (c.decorations.includes(n.id)) continue;
      const p = pose(n, t);
      if (p.opacity < 0.5 || sceneStyle(layer, n.id, t).opacity === 0) continue;
      const fx = accents(layer, n, t);
      if (fx.opacity < 0.5) continue;
      const w = n.w * p.scale * fx.scale,
        h = n.h * p.scale * fx.scale;
      if (movement?.offsets.size && n.kind === 'browser') {
        for (const child of n.children) {
          if (!movement.offsets.has(child.id) || pose(child, t).opacity < 0.5) continue;
          const r = movement.rects.get(child.id)!;
          for (const sibling of n.children) {
            if (child === sibling || pose(sibling, t).opacity < 0.5) continue;
            if (overlap(r, movement.rects.get(sibling.id)!) > c.overlap) record(child.id, t, sibling.id);
          }
        }
      }
      const d = movement?.offsets.get(n.id);
      const x = n.x + (d?.x ?? 0) + fx.dx + (n.w - w) / 2,
        y = n.y + (d?.y ?? 0) + p.dy + fx.dy + (n.h - h) / 2;
      const b = { id: n.id, x, y, w, h, group: groups.get(n.id) ?? -1 };
      if (x < safe.x - 1 || y < safe.top - 1 || x + w > 1081 - safe.x || y + h > 1921 - safe.bottom)
        record(n.id, t);
      for (const a of boxes) {
        if (a.group >= 0 && b.group >= 0 && a.group !== b.group) continue;
        if (overlap(a, b) > c.overlap) record(n.id, t, a.id);
      }
      boxes.push(b);
    }
  }
  for (const h of hits.values()) {
    if (h.last - h.first < 0.2) continue;
    issues.push(
      issue(
        h.other ? 'OVERLAP' : 'SAFE_MOTION',
        h.other ? 'Возможное перекрытие с ' + h.other : 'Возможен выход за безопасную область',
        'Проверьте в Chromium позицию, анимацию и порядок слоёв.',
        h.first,
        h.last,
        'WARNING',
        h.id,
      ),
    );
  }
}
export function inspectScene(raw: unknown, c: Settings) {
  const issues: Finding[] = [],
    marks: Mark[] = [];
  const parsed = LayerSchema.safeParse(raw);
  if (!parsed.success) {
    for (const e of parsed.error.issues) {
      const path = e.path.join('.');
      let ref: { id: string; t?: number } | undefined;
      let obj: unknown = raw;
      for (const k of e.path) {
        if (!obj || typeof obj !== 'object') break;
        if ('id' in obj && typeof obj.id === 'string') ref = obj as { id: string; t?: number };
        obj = Reflect.get(obj, k);
      }
      const at = typeof ref?.t === 'number' ? ref.t : 0;
      issues.push(
        issue(
          'SCHEMA',
          path + ' — ' + e.message,
          'Исправьте данные по r2/layer.schema.json.',
          at,
          at,
          'FAIL',
          typeof ref?.id === 'string' ? ref.id : undefined,
        ),
      );
    }
    return { issues, marks };
  }
  const l = parsed.data;
  const seen = new Set<string>();
  const mark = (time: number, label: string) => marks.push({ time, label });
  function inspect(n: Item, parent?: Item) {
    const end = n.end ?? parent?.end ?? l.duration;
    const fail = (code: string, text: string, fix: string) =>
      issues.push(issue(code, text, fix, n.t, end, 'FAIL', n.id));
    const warn = (code: string, text: string, fix: string) =>
      issues.push(issue(code, text, fix, n.t, end, 'WARNING', n.id));
    if (seen.has(n.id)) fail('DUPLICATE_ID', 'Идентификатор повторяется', 'Задайте уникальный id.');
    seen.add(n.id);
    if (n.t >= end || end > l.duration || (parent && (end <= parent.t || n.t >= (parent.end ?? l.duration))))
      fail('TIMING', 'Элемент вне интервала показа', 'Сверьте t и end с родителем и длительностью.');
    if (
      !parent &&
      l.safe &&
      (n.x < l.safe.x || n.y < l.safe.top || n.x + n.w > 1080 - l.safe.x || n.y + n.h > 1920 - l.safe.bottom)
    )
      fail('SAFE_ZONE', 'Рамка вне safe', 'Сдвиньте элемент или уменьшите его размер.');
    const size = n.size ?? l.size;
    const checkTime = (at: number, dur: number) => {
      if (at < n.t || at + dur > end + 1e-7)
        fail('TIMING', 'Событие выходит за интервал элемента', 'Скорректируйте начало и длительность события.');
    };
    function text(value: string, w: number, font = size) {
      if (!value) return;
      const longest = Math.max(...value.split('\n').map((s) => Array.from(s).length));
      if (longest * font * 0.5 > w * 1.12)
        warn(
          'TEXT_OVERFLOW',
          'Текст может не поместиться по ширине',
          'Увеличьте ширину, сократите строку и измерьте её в Chromium.',
        );
    }
    if (n.kind === 'graphic') {
      if (n.t + n.animate > end + 1e-7)
        warn('ANIMATION_END', 'Анимация дольше показа элемента', 'Сократите animate или продлите показ.');
      const v = n.visual;
      if (v.type === 'image') return;
      if (v.type === 'icon' || v.type === 'connection') return;
      if (v.type === 'heading') {
        text(v.text, n.w);
        if (n.t > 0) mark(n.t, 'Заголовок ' + n.id);
      }
      if (v.type === 'info') text(v.title, n.w * (v.icon ? 0.7 : 0.9));
      if (v.type === 'counter') text(v.to.toFixed(v.decimals) + v.unit, n.w);
      if (v.type === 'sequence' && v.mode !== 'timeline' && n.h / v.steps.length < c.minFont * 1.5)
        warn('TEXT_OVERFLOW', 'Мало места для шагов', 'Увеличьте высоту блока.');
    } else if (n.kind === 'browser') {
      mark(n.t, 'Браузер ' + n.id);
      n.scroll.forEach((s) => checkTime(s.t, s.dur));
      for (const v of n.navigation) {
        checkTime(v.t, 0);
        mark(v.t, 'Вкладка ' + n.id);
      }
      for (const [i, child] of n.children.entries()) {
        inspect(child, n);
        if (child.x < 0 || child.x + child.w > n.w)
          issues.push(
            issue(
              'BROWSER_CLIP',
              'Рамка обрезана по ширине окна',
              'Проверьте координаты дочернего элемента.',
              Math.max(child.t, n.t),
              child.end ?? end,
              'WARNING',
              child.id,
            ),
          );
        for (const previous of n.children.slice(0, i)) {
          const start = Math.max(child.t, previous.t),
            finish = Math.min(child.end ?? end, previous.end ?? end);
          if (finish - start > 0.3 && overlap(child, previous) > c.overlap)
            issues.push(
              issue(
                'OVERLAP',
                'В браузере возможно перекрытие с ' + previous.id,
                'Проверьте позиции и интервал смены состояний.',
                start,
                finish,
                'WARNING',
                child.id,
              ),
            );
        }
      }
    } else if (n.kind === 'terminal') {
      mark(n.t, 'Терминал ' + n.id);
      for (const [i, row] of n.lines.entries()) {
        checkTime(row.t, row.typing);
        if (row.progress) checkTime(row.progress.t, row.progress.dur);
        text(row.text, n.w - 84);
        if (154 + i * n.gap + size > n.h)
          warn('TEXT_OVERFLOW', 'Строка выходит за терминал', 'Увеличьте высоту терминала.');
      }
    } else {
      if (n.progress) checkTime(n.progress.t, n.progress.dur);
      if (n.typing) checkTime(n.typing.t, n.typing.dur);
      if (n.kind === 'wave' || n.kind === 'progress') return;
      text(n.text, n.w - (n.kind === 'card' ? 200 : 0));
      text(n.detail, n.w, size * 0.73);
      if (n.text && n.h < size) warn('TEXT_OVERFLOW', 'Высота меньше кегля', 'Увеличьте высоту.');
    }
    if (size < c.minFont)
      warn('SMALL_FONT', 'Задан кегль ' + size + ' px', 'Увеличьте шрифт или проверьте читаемость на телефоне.');
  }
  for (const n of l.items) inspect(n);
  for (const e of l.cursor?.events ?? []) {
    mark(e.t, 'Начало движения → ' + e.target);
    mark(e.t + e.dur, e.action + ' ' + e.target);
    if (!seen.has(e.target))
      issues.push(
        issue('REFERENCE', 'Нет цели курсора', 'Укажите существующий id.', e.t, e.t + e.dur, 'FAIL', e.target),
      );
  }
  const top = new Set(l.items.map((n) => n.id));
  for (const s of l.motion?.scenes ?? []) {
    const cut = s.transition;
    if (cut) {
      mark(cut.t, cut.type + ' начало');
      mark(cut.t + cut.dur, cut.type + ' конец');
    }
    for (const id of s.items)
      if (!top.has(id))
        issues.push(
          issue('REFERENCE', 'Нет участника сцены', 'Проверьте items.', cut?.t ?? 0, l.duration, 'FAIL', id),
        );
  }
  for (const e of l.motion?.events ?? [])
    for (const id of e.targets)
      if (!top.has(id))
        issues.push(issue('REFERENCE', 'Нет цели события', 'Проверьте targets.', e.t, e.t + e.dur, 'FAIL', id));
  try {
    preflight(raw, c.fps);
  } catch (e) {
    const id = e instanceof RasterError ? e.id : String(e).split(': ').at(-1);
    const target = l.items.find((n) => n.id === id);
    issues.push(
      issue(
        e instanceof RasterError ? 'ASSET' : 'SCENE_INVALID',
        String(e),
        e instanceof RasterError ? 'Проверьте формат, размер и содержимое растра.' : 'Проверьте межэлементные ограничения parseLayer.',
        target?.t ?? 0,
        target?.end ?? l.duration,
        'FAIL',
        target?.id,
      ),
    );
  }
  if (!issues.some((i) => i.severity === 'FAIL')) geometry(l, c, issues);
  return { issues, marks, duration: l.duration };
}
