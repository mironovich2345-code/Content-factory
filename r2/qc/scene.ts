import { diagnostics, detailLimit, short } from './diagnostics.js';
import { timingErrors, epsilon, before } from '../mg/timing.js';
import { LayerSchema, pose, layout, scrollAt, chromeHeight, type Layer, type Item } from '../mg/model.js';
import { accents, sceneStyle, entranceTimes } from '../mg/presets.js';
import { issue, type Settings } from './config.js';
import { localTime, sampleIndex, type FrameGrid } from '../mg/grid.js';
import { preflight, preflightOnGrid } from '../mg/preflight.js';
import { RasterError } from '../mg/raster.js';

export interface Mark {
  frame?: number;
  time: number;
  label: string;
}
export type LabelExtent = { right: number; top: number; bottom: number };
export interface TextMeasurements {
  hits: [string, string, number?][];
  wrapped: [string, number][];
  labels: [string, LabelExtent][];
}
type Box = { content: Rect[]; id: string; x: number; y: number; w: number; h: number; group: number };
type Rect = { x: number; y: number; w: number; h: number };
function overlap(a: Rect, b: Rect) {
  const x = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const y = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return (Math.max(0, x) * Math.max(0, y)) / Math.min(a.w * a.h, b.w * b.h);
}
function geometry(
  layer: Layer,
  c: Settings,
  sink: Pick<ReturnType<typeof diagnostics>, 'push'>,
  labels = new Map<string, LabelExtent>(),
  grid?: FrameGrid,
) {
  const glass = new Set<string>();
  const borders = new Map<string, number>();
  for (const effect of layer.effects ?? []) {
    if (effect.type === 'glass') glass.add(effect.target);
    if (effect.type === 'outline' && effect.opacity > 0) borders.set(effect.target, effect.width);
  }
  const groups = new Map<string, number>();
  layer.motion?.scenes.forEach((s, i) => s.items.forEach((id) => groups.set(id, i)));
  const safe = layer.safe ?? { x: 0, top: 0, bottom: 0 };
  type Hit = { id: string; other?: string; first: number; last: number };
  const hits = new Map<string, Hit>();
  const visible = new Set<string>();
  const sampled = new Set<string>();
  function record(id: string, t: number, other?: string) {
    const key = id + ':' + (other ?? '');
    const h = hits.get(key);
    if (h && t - h.last <= 1 / hz + epsilon) h.last = t;
    else {
      if (h) finish(h);
      hits.set(key, { id, other, first: t, last: t });
    }
  }
  // Sample top-level geometry before clipping and children in the scrolling viewport.
  const hasDrag = layer.cursor?.events.some((e) => e.action === 'drag');
  // For a host placement evaluate actual frames, never synthetic 0.1 s
  // instants. Bound long scenes by decimating on integer frame indices.
  const stride = grid ? Math.ceil(grid.durationInFrames / 6000) : 1;
  const hz = grid ? grid.fps / stride : Math.min(c.fps, 10, 6000 / layer.duration);
  const count = grid ? grid.durationInFrames : Math.ceil(layer.duration * hz);
  const lastSample = Math.ceil((count - 1) / stride);
  for (let sample = 0; sample <= lastSample; sample++) {
    const i = Math.min(sample * stride, count - 1);
    const t = grid ? localTime(grid, i) : i / hz;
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
      if (n.kind === 'browser') {
        const scroll = movement?.scrolls.get(n.id) ?? scrollAt(n, t);
        for (const child of n.children) {
          if (visible.has(child.id)) continue;
          const cp = pose(child, t);
          if (!cp.opacity) continue;
          sampled.add(child.id);
          const y =
            child.y +
            cp.dy -
            scroll +
            (movement?.offsets.get(child.id)?.y ?? 0) +
            (child.h * (1 - cp.scale)) / 2;
          if (y < n.h - chromeHeight && y + child.h * cp.scale > 0) visible.add(child.id);
        }
      }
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
      // Retain the full box for safe zones, animated decorations and unmeasured content.
      const extent = !glass.has(n.id) && labels.get(n.id);
      const content = [
        extent && !fx.shadows.length && !layer.cursor
          ? { x, y: y + h * extent.top, w: w * extent.right, h: h * (extent.bottom - extent.top) }
          : { x, y, w, h },
      ];
      // The moving stroke can occupy any edge, but never fills the interior.
      const stroke = borders.get(n.id);
      if (extent && stroke) {
        const d = stroke * p.scale * fx.scale;
        content.push(
          { x, y, w, h: d },
          { x, y: y + h - d, w, h: d },
          { x, y, w: d, h },
          { x: x + w - d, y, w: d, h },
        );
      }
      const b = { content, id: n.id, x, y, w, h, group: groups.get(n.id) ?? -1 };
      if (x < safe.x - 1 || y < safe.top - 1 || x + w > 1081 - safe.x || y + h > 1921 - safe.bottom)
        record(n.id, t);
      for (const a of boxes) {
        if (a.group >= 0 && b.group >= 0 && a.group !== b.group) continue;
        if (overlap(a, b) <= c.overlap) continue;
        // A scene transition may move an entire group independently of item poses.
        if (a.group < 0 && b.group < 0 && !a.content.some((r) => b.content.some((s) => overlap(r, s) > 0)))
          continue;
        record(n.id, t, a.id);
      }
      boxes.push(b);
    }
  }
  for (const n of layer.items) {
    if (n.kind !== 'browser') continue;
    for (const child of n.children) {
      if (sampled.has(child.id) && !visible.has(child.id))
        sink.push(
          issue(
            'BROWSER_CLIP',
            'Элемент не виден по вертикали ни в одной пробе окна',
            'Проверьте координаты и прокрутку.',
            Math.max(child.t, n.t),
            Math.min(child.end ?? layer.duration, n.end ?? layer.duration),
            'WARNING',
            child.id,
          ),
        );
    }
  }
  for (const h of hits.values()) finish(h);
  function finish(h: Hit) {
    if (before(h.last - h.first, 0.2)) return;
    sink.push(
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
export function inspectScene(
  raw: unknown,
  c: Settings,
  measure?: (layer: Layer) => TextMeasurements | undefined,
) {
  return inspectOnGrid(raw, c, measure);
}
export function inspectOnGrid(
  raw: unknown,
  c: Settings,
  measure?: (layer: Layer) => TextMeasurements | undefined,
  grid?: FrameGrid,
  expectedDuration?: number,
) {
  const sink = diagnostics(),
    issues = sink.issues,
    marks: Mark[] = [];
  const parsed = LayerSchema.safeParse(raw);
  if (!parsed.success) {
    for (const e of parsed.error.issues.slice(0, detailLimit)) {
      const path = e.path.join('.');
      let ref: { id: string; t?: number } | undefined;
      let obj: unknown = raw;
      for (const k of e.path) {
        if (!obj || typeof obj !== 'object') break;
        if ('id' in obj && typeof obj.id === 'string') ref = obj as { id: string; t?: number };
        obj = Reflect.get(obj, k);
      }
      const at = typeof ref?.t === 'number' ? ref.t : 0;
      sink.push(
        issue(
          'SCHEMA',
          short(path, 100) + ' — ' + short(e.message, 150),
          'Исправьте данные по r2/layer.schema.json.',
          at,
          at,
          'FAIL',
          ref?.id && /^[a-zA-Z][\w-]{0,63}$/.test(ref.id) ? ref.id : undefined,
        ),
      );
    }
    return { issues, marks, hidden: parsed.error.issues.length - issues.length };
  }
  const l = parsed.data;
  const seen = new Set<string>();
  const mark = (time: number, label: string) => marks.push({ time, label });
  function inspect(n: Item, parent?: Item) {
    const end = n.end ?? parent?.end ?? l.duration;
    const fail = (code: string, text: string, fix: string) =>
      sink.push(issue(code, text, fix, n.t, end, 'FAIL', n.id));
    const warn = (code: string, text: string, fix: string) =>
      sink.push(issue(code, text, fix, n.t, end, 'WARNING', n.id));
    if (seen.has(n.id)) fail('DUPLICATE_ID', 'Идентификатор повторяется', 'Задайте уникальный id.');
    seen.add(n.id);
    for (const error of timingErrors(n, l.duration, parent))
      fail('TIMING', error, 'Сверьте время элемента и событий с родителем и длительностью.');
    if (
      !parent &&
      l.safe &&
      (n.x < l.safe.x || n.y < l.safe.top || n.x + n.w > 1080 - l.safe.x || n.y + n.h > 1920 - l.safe.bottom)
    )
      fail('SAFE_ZONE', 'Рамка вне safe', 'Сдвиньте элемент или уменьшите его размер.');
    const size = n.size ?? l.size;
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
      for (const v of n.navigation) {
        mark(v.t, 'Вкладка ' + n.id);
      }
      for (const [i, child] of n.children.entries()) {
        inspect(child, n);
        if (child.x < 0 || child.x + child.w > n.w)
          sink.push(
            issue(
              'BROWSER_CLIP',
              'Рамка обрезана по ширине окна',
              'Проверьте координаты дочернего элемента.',
              Math.max(child.t, n.t),
              Math.min(child.end ?? end, end),
              'WARNING',
              child.id,
            ),
          );
        for (const previous of n.children.slice(0, i)) {
          const start = Math.max(n.t, child.t, previous.t),
            finish = Math.min(end, child.end ?? end, previous.end ?? end);
          if (before(0.3, finish - start) && overlap(child, previous) > c.overlap)
            sink.push(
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
        text(row.text, n.w - 84);
        if (154 + i * n.gap + size > n.h)
          warn('TEXT_OVERFLOW', 'Строка выходит за терминал', 'Увеличьте высоту терминала.');
      }
    } else {
      if (n.kind === 'wave' || n.kind === 'progress') return;
      text(n.text, n.w - (n.kind === 'card' ? 200 : 0));
      text(n.detail, n.w, size * 0.73);
      if (n.text && n.h < size) warn('TEXT_OVERFLOW', 'Высота меньше кегля', 'Увеличьте высоту.');
    }
    if (size < c.minFont)
      warn(
        'SMALL_FONT',
        'Задан кегль ' + size + ' px',
        'Увеличьте шрифт или проверьте читаемость на телефоне.',
      );
  }
  for (const n of l.items) inspect(n);
  for (const e of l.cursor?.events ?? []) {
    mark(e.t, 'Начало движения → ' + e.target);
    mark(e.t + e.dur, e.action + ' ' + e.target);
    if (!seen.has(e.target))
      sink.push(
        issue(
          'REFERENCE',
          'Нет цели курсора',
          'Укажите существующий id.',
          e.t,
          e.t + e.dur,
          'FAIL',
          e.target,
        ),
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
        sink.push(
          issue('REFERENCE', 'Нет участника сцены', 'Проверьте items.', cut?.t ?? 0, l.duration, 'FAIL', id),
        );
  }
  const entrances = entranceTimes(l);
  for (const e of l.motion?.events ?? []) {
    if (grid) {
      mark(e.t, e.type + ' начало');
      mark(e.t + e.dur, e.type + ' конец');
      // Pulse effects have zero strength at both endpoints.
      if (['flash', 'highlight', 'enlarge', 'focus'].includes(e.type)) {
        let first = sampleIndex(grid, e.t);
        if (first < grid.durationInFrames && localTime(grid, first) <= e.t) first++;
        if (first >= sampleIndex(grid, e.t + e.dur))
          sink.push(
            issue(
              'UNSAMPLED_ACCENT',
              e.type + ' между кадрами',
              'Продлите акцент или сдвиньте начало.',
              e.t,
              e.t + e.dur,
              'WARNING',
            ),
          );
      }
    }
    for (const id of e.targets) {
      if (!top.has(id))
        sink.push(issue('REFERENCE', 'Нет цели события', 'Проверьте targets.', e.t, e.t + e.dur, 'FAIL', id));
      else if (
        ['flash', 'highlight', 'enlarge', 'focus'].includes(e.type) &&
        !before(entrances.get(id) ?? 0, e.t + e.dur)
      )
        sink.push(
          issue(
            'HIDDEN_ACCENT',
            'Акцент заканчивается до появления цели',
            'Сдвиньте акцент с учётом задержки stagger.',
            e.t,
            e.t + e.dur,
            'WARNING',
            id,
          ),
        );
    }
  }
  let layer: Layer | undefined;
  try {
    if (grid && (grid.fps !== c.fps || (expectedDuration !== undefined && expectedDuration !== l.duration)))
      throw Error('Layer duration or FPS differs from placement');
    layer = grid ? preflightOnGrid(raw, grid) : preflight(raw, c.fps);
  } catch (e) {
    const id = e instanceof RasterError ? e.id : String(e).split(': ').at(-1);
    const target = l.items.find((n) => n.id === id);
    sink.push(
      issue(
        e instanceof RasterError ? 'ASSET' : 'SCENE_INVALID',
        String(e),
        e instanceof RasterError
          ? 'Проверьте формат, размер и содержимое растра.'
          : 'Проверьте межэлементные ограничения parseLayer.',
        target?.t ?? 0,
        target?.end ?? l.duration,
        'FAIL',
        target?.id,
      ),
    );
  }
  if (layer && !issues.some((i) => i.severity === 'FAIL')) {
    const measured = measure?.(layer);
    if (measured) {
      const wrapped = new Map(measured.wrapped);
      for (let i = issues.length - 1; i >= 0; i--) {
        const { code, id } = issues[i]!;
        if (!sink.hidden && code === 'TEXT_OVERFLOW' && id && (wrapped.get(id) ?? -1) >= c.minFont)
          issues.splice(i, 1);
      }
    }
    geometry(l, c, sink, new Map(measured?.labels), grid);
  }
  return { issues, marks, duration: l.duration, hidden: sink.hidden };
}
