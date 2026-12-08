import { z } from 'zod';

/**
 * CF-06.1: единое восстановление ответов модели. Модель не обязана знать лимиты длины, поэтому
 * технические отклонения (слишком длинная строка/массив) исправляются детерминированно — обрезкой по границе слова,
 * без изменения смысла; всё остальное отклоняет только свой элемент, а не весь ответ.
 */

type Any = z.ZodType;
interface Def { type?: string; shape?: Record<string, Any>; innerType?: Any; element?: Any; checks?: { _zod?: { def?: { check?: string; maximum?: number } } }[] }
const defOf = (s: Any): Def => ((s as unknown as { def?: Def; _def?: Def }).def ?? (s as unknown as { _def?: Def })._def ?? {}) as Def;

function maxOf(s: Any, kind: 'string' | 'array'): number | undefined {
  let m: number | undefined;
  for (const c of defOf(s).checks ?? []) {
    const d = c._zod?.def;
    if (d?.check === 'max_length' && typeof d.maximum === 'number') m = Math.min(m ?? Infinity, d.maximum);
  }
  const direct = (s as unknown as { maxLength?: number | null }).maxLength;
  if (kind === 'string' && typeof direct === 'number') m = Math.min(m ?? Infinity, direct);
  return m;
}

/** Обрезка по границе слова (в символах Unicode), без многоточия: лимит — жёсткий. */
export function fitString(text: string, max: number): string {
  const chars = [...text.trim()];
  if (chars.length <= max) return chars.join('');
  let cut = chars.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  if (lastSpace >= Math.floor(max * 0.6)) cut = cut.slice(0, lastSpace);
  return cut.join('').replace(/[\s,;:—–-]+$/u, '');
}

/** Поля, которые не обрезаются автоматически: произносимый текст — обрезка изменила бы смысл, такой сценарий уходит на целевую доработку. */
export const SPOKEN_KEYS: ReadonlySet<string> = new Set(['text', 'say']);
const NO_KEYS: ReadonlySet<string> = new Set();

export interface Repair { path: string; kind: 'trimmed' | 'truncated-array'; from: number; to: number }

/** Рекурсивно приводит значение к лимитам схемы. Возвращает новое значение и список правок. */
export function clampToSchema(schema: Any, value: unknown, path = '', repairs: Repair[] = [], keep: ReadonlySet<string> = NO_KEYS): { value: unknown; repairs: Repair[] } {
  const def = defOf(schema);
  switch (def.type) {
    case 'default':
    case 'optional':
    case 'nullable':
      return def.innerType ? clampToSchema(def.innerType, value, path, repairs, keep) : { value, repairs };
    case 'string': {
      if (typeof value !== 'string') return { value, repairs };
      const max = maxOf(schema, 'string');
      if (max !== undefined && [...value].length > max) {
        const fitted = fitString(value, max);
        // обрезка не должна терять цифры/проценты: если в отрезанном хвосте есть числа, значение не трогаем —
        // поле не пройдёт проверку, и элемент уйдёт на целевую доработку или будет отброшен, а не опубликован с искажённым фактом
        if (/\d/.test(value.slice(fitted.length))) {
          return { value, repairs };
        }
        repairs.push({ path, kind: 'trimmed', from: [...value].length, to: [...fitted].length });
        return { value: fitted, repairs };
      }
      return { value, repairs };
    }
    case 'array': {
      if (!Array.isArray(value)) return { value, repairs };
      const max = maxOf(schema, 'array');
      let arr = value;
      if (max !== undefined && arr.length > max) {
        repairs.push({ path, kind: 'truncated-array', from: arr.length, to: max });
        arr = arr.slice(0, max);
      }
      const el = def.element;
      return { value: el ? arr.map((v, i) => clampToSchema(el, v, `${path}[${i}]`, repairs, keep).value) : arr, repairs };
    }
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value) || !def.shape) return { value, repairs };
      const out: Record<string, unknown> = { ...(value as Record<string, unknown>) };
      for (const [k, sub] of Object.entries(def.shape)) if (k in out && !keep.has(k)) out[k] = clampToSchema(sub, out[k], path ? `${path}.${k}` : k, repairs, keep).value;
      return { value: out, repairs };
    }
    default:
      return { value, repairs };
  }
}

export interface LenientResult<T> { items: T[]; repaired: number; dropped: number; errors: string[]; repairs: Repair[] }

/**
 * Поэлементный разбор пачки: каждый элемент сначала приводится к лимитам, затем проверяется. Негодный элемент
 * отбрасывается с понятной причиной (поле и сообщение), остальные сохраняются.
 */
export function parseItemsLenient<T>(itemSchema: z.ZodType<T>, rawItems: unknown, label = 'элемент'): LenientResult<T> {
  const res: LenientResult<T> = { items: [], repaired: 0, dropped: 0, errors: [], repairs: [] };
  if (!Array.isArray(rawItems)) {
    res.errors.push('ответ не содержит списка');
    return res;
  }
  rawItems.forEach((raw, i) => {
    const { value, repairs } = clampToSchema(itemSchema, raw, `[${i}]`);
    const parsed = itemSchema.safeParse(value);
    if (parsed.success) {
      res.items.push(parsed.data);
      if (repairs.length) {
        res.repaired++;
        res.repairs.push(...repairs);
      }
    } else {
      res.dropped++;
      const issue = parsed.error.issues[0];
      res.errors.push(`${label} ${i + 1}: поле «${issue?.path.join('.') || '?'}» — ${issue?.message ?? 'не соответствует схеме'}`);
    }
  });
  return res;
}

/** Добавляет в JSON Schema подсказки о лимитах (description), чтобы модель знала их заранее. Структуру схемы не меняет. */
export function withLimitHints<S extends Record<string, unknown>>(jsonSchema: S, zodSchema: Any): S {
  const walk = (js: unknown, zs: Any): unknown => {
    if (!js || typeof js !== 'object') return js;
    const node = { ...(js as Record<string, unknown>) };
    const base = unwrap(zs);
    const bd = defOf(base);
    if (node.type === 'string') {
      const max = maxOf(base, 'string');
      if (max !== undefined) node.description = `${node.description ? node.description + '. ' : ''}не длиннее ${max} символов`;
    } else if (node.type === 'array' && bd.element && node.items) {
      node.items = walk(node.items, bd.element);
      const max = maxOf(base, 'array');
      if (max !== undefined) node.description = `${node.description ? node.description + '. ' : ''}не более ${max} элементов`;
    } else if (node.type === 'object' && bd.shape && node.properties) {
      const props: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node.properties as Record<string, unknown>)) props[k] = bd.shape[k] ? walk(v, bd.shape[k]!) : v;
      node.properties = props;
    }
    return node;
  };
  return walk(jsonSchema, zodSchema) as S;
}

function unwrap(s: Any): Any {
  let cur = s;
  for (let i = 0; i < 5; i++) {
    const d = defOf(cur);
    if ((d.type === 'default' || d.type === 'optional' || d.type === 'nullable') && d.innerType) cur = d.innerType;
    else break;
  }
  return cur;
}
