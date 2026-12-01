/**
 * Смысловое сравнение (CF-05.1): повтор определяется по СМЫСЛУ, а не по заголовку.
 * Текст приводится к набору основ слов (первые 5 букв, без служебных слов) и биграмм основ; сходство — взвешенный
 * коэффициент Жаккара. Два ролика с разными заголовками, но про одно и то же («совещание без решений» / «встреча,
 * после которой ничего не меняется») получают высокое сходство, а разные ракурсы одной проблемы — низкое.
 */
const STOP = new Set([
  'и', 'в', 'во', 'на', 'не', 'с', 'со', 'по', 'за', 'а', 'но', 'что', 'как', 'о', 'об', 'от', 'для', 'к', 'у', 'из', 'же', 'это', 'когда', 'без', 'или', 'ли', 'бы', 'то', 'все', 'всё', 'его', 'её', 'их',
  'он', 'она', 'они', 'мы', 'вы', 'ты', 'я', 'мне', 'тебе', 'нам', 'вам', 'ему', 'ей', 'так', 'уже', 'ещё', 'еще', 'вот', 'тут', 'там', 'был', 'была', 'были', 'будет', 'есть', 'нет', 'да', 'до', 'при',
  'про', 'над', 'под', 'через', 'после', 'перед', 'чтобы', 'если', 'тоже', 'очень', 'просто', 'только', 'можно', 'нужно', 'надо', 'свой', 'своя', 'своё', 'мой', 'твой', 'этот', 'эта', 'эти', 'тот',
]);

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е');

/** Основы значимых слов текста по порядку. */
export function stems(text: string): string[] {
  return norm(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 2 && !STOP.has(w))
    .map((w) => (/^\d+$/.test(w) ? '#' : w.slice(0, 5)));
}

export interface Signature {
  words: Set<string>;
  pairs: Set<string>;
}

export function signature(text: string): Signature {
  const st = stems(text);
  return { words: new Set(st), pairs: new Set(st.slice(1).map((w, i) => `${st[i]}_${w}`)) };
}

const jaccard = (a: Set<string>, b: Set<string>): number => {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
};

/** Сходство 0…1: слова (вес 0,6) и пары слов (вес 0,4, ловит общий сюжет, а не просто общую лексику). */
export function similarity(a: Signature, b: Signature): number {
  return 0.6 * jaccard(a.words, b.words) + 0.4 * jaccard(a.pairs, b.pairs);
}

/** Пороги: тема (короткий текст) и сценарий (длинный текст, больше общей лексики). */
export const TOPIC_REPEAT = 0.22;
export const SCRIPT_REPEAT = 0.3;

export interface RepeatHit {
  id: string;
  score: number;
}

/** Ближайший по смыслу из имеющихся; повтор — если сходство не ниже порога. */
export function nearest(text: string, others: { id: string; text: string }[], threshold: number): RepeatHit | undefined {
  const s = signature(text);
  let best: RepeatHit | undefined;
  for (const o of others) {
    const score = similarity(s, signature(o.text));
    if (score >= threshold && (!best || score > best.score)) best = { id: o.id, score: Math.round(score * 100) / 100 };
  }
  return best;
}
