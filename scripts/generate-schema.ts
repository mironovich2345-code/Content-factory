import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../src/config/env.js';
import { scenarioJsonSchema } from '../src/schema/scenario.js';

const out = path.join(PROJECT_ROOT, 'schemas', 'scenario.schema.json');
const schema = { $id: 'https://content-factory.local/schemas/scenario-1.0.json', title: 'AI Content Factory — сценарий мультфильма', ...scenarioJsonSchema() };
writeFileSync(out, JSON.stringify(schema, null, 2) + '\n');
console.log(`Схема записана: ${path.relative(PROJECT_ROOT, out)}`);
