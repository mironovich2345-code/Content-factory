import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { EXPERT_PLAN_FIXTURES } from '../src/expert/fixtures.js';
import { packageJsonSchema } from '../src/queue/schema.js';

/**
 * CF-07: генерация документации для автора пакетов (ChatGPT): JSON Schema и пример пакета из четырёх сценариев.
 *   npx tsx scripts/cf07-docs.ts
 */
const OUT = path.resolve('docs/cf07');
mkdirSync(OUT, { recursive: true });
writeFileSync(path.join(OUT, 'script-package.schema.json'), `${JSON.stringify(packageJsonSchema(), null, 2)}\n`);

const story = (i: number) => ({ ...structuredClone(EXPERT_PLAN_FIXTURES[i]!), id: `example-${i + 1}` });
const f3 = EXPERT_PLAN_FIXTURES[3]!;
const pack = {
  schema: 'cf-script-package-1',
  scripts: [
    story(0),
    story(1),
    story(2),
    // четвёртый — обычным текстом: движок сам адаптирует его (текст озвучки не меняется)
    { format: 'text', id: 'example-4', title: f3.title, text: f3.segments.map((s) => s.text).join(' '), descriptions: undefined },
  ],
};
// пустые поля в примере не показываются: автору ChatGPT нужен короткий образец, необязательное можно опускать
const compact = JSON.stringify(pack, (_k, v: unknown) => (v === null || v === undefined ? undefined : v), 2);
writeFileSync(path.join(OUT, 'example-package.json'), `${compact}\n`);
console.log('готово:', OUT);
