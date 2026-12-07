import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { packageJsonSchema } from '../src/queue/schema.js';
import { ScriptQueue } from '../src/queue/queue.js';
import { BotStore } from '../src/bot/store.js';
import { testEnv, tmpDir } from './helpers.js';

describe('CF-07: документация и пример пакета', () => {
  it('JSON Schema в docs/cf07 актуальна (сгенерирована из кода: npx tsx scripts/cf07-docs.ts)', () => {
    const file = JSON.parse(readFileSync('docs/cf07/script-package.schema.json', 'utf8')) as unknown;
    expect(file).toEqual(JSON.parse(JSON.stringify(packageJsonSchema())));
  });

  it('пример пакета из 4 сценариев (3 раскадровки + 1 текст) импортируется без ошибок', async () => {
    const env = testEnv({ CF_DATA_DIR: tmpDir() });
    const q = new ScriptQueue({ env, store: new BotStore(env.CF_DATA_DIR) });
    const r = await q.importRaw(readFileSync('docs/cf07/example-package.json', 'utf8'), 'miniapp', 'example-package.json');
    expect(r.rejected, JSON.stringify(r.rejected)).toHaveLength(0);
    expect(r.duplicates).toHaveLength(0);
    expect(r.accepted).toHaveLength(4);
    expect(q.counts()).toMatchObject({ ready_to_produce: 3, imported: 1 });
  });

  it('инструкция для ChatGPT упоминает схему, лимит 20 сценариев в партии и запрет на координаты и тайминги', () => {
    const md = readFileSync('docs/cf07/CHATGPT-PROMPT.md', 'utf8');
    expect(md).toMatch(/cf-script-package-1/);
    expect(md).toMatch(/20 сценариев/);
    expect(md).toMatch(/координат/i);
    expect(md).toMatch(/тайминг/i);
  });
});
