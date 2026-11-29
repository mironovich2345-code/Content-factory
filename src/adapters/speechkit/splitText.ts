/**
 * Безопасное деление длинного текста на фрагменты для синтеза.
 *
 * Порядок границ (от лучшей к худшей): предложения → части предложения (, ; : —) → слова →
 * жёсткий разрез (только для «слов» длиннее лимита). Фрагменты жадно упаковываются до лимита,
 * чтобы не плодить лишние запросы: каждый запрос тарифицируется отдельно и минимум одной единицей.
 */

export function normalizeText(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

const len = (s: string) => [...s].length;

function splitBy(text: string, re: RegExp): string[] {
  return text
    .split(re)
    .map((s) => s.trim())
    .filter(Boolean);
}

function hardCut(word: string, max: number): string[] {
  const chars = [...word];
  const out: string[] = [];
  for (let i = 0; i < chars.length; i += max) out.push(chars.slice(i, i + max).join(''));
  return out;
}

/** Атомарные фрагменты, каждый не длиннее max. */
function atoms(text: string, max: number): string[] {
  if (len(text) <= max) return [text];
  const sentences = splitBy(text, /(?<=[.!?…])\s+/);
  if (sentences.length > 1) return sentences.flatMap((s) => atoms(s, max));
  const clauses = splitBy(text, /(?<=[,;:])\s+|\s+(?=[—–]\s)/);
  if (clauses.length > 1) return clauses.flatMap((c) => atoms(c, max));
  const words = splitBy(text, /\s+/);
  if (words.length > 1) return words.flatMap((w) => atoms(w, max));
  return hardCut(text, max);
}

export function splitForSynthesis(text: string, maxChars: number): string[] {
  if (!Number.isInteger(maxChars) || maxChars < 20) throw new Error('maxChars должен быть целым числом ≥ 20');
  const clean = normalizeText(text);
  if (!clean) return [];
  const chunks: string[] = [];
  let current = '';
  for (const a of atoms(clean, maxChars)) {
    const candidate = current ? `${current} ${a}` : a;
    if (len(candidate) <= maxChars) current = candidate;
    else {
      if (current) chunks.push(current);
      current = a;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}
