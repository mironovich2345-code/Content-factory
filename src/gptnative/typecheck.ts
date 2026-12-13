import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { PROJECT_ROOT } from '../config/env.js';

/**
 * CF-09.8.2: семантическая проверка кода сцен против ФАКТИЧЕСКОГО API набора (@cf/kit) компилятором TypeScript.
 * Бесплатно, без сети, без рендера. Ловит то, что пропускает AST-проверка (CF-AUDIT-02 §4.2):
 * несуществующие экспорты набора, неверные позы, предметы, локации, эмоции и пропсы компонентов.
 * Строгий режим выключен намеренно: неявный any в колбэках не ошибка сцены и не должен вызывать платное исправление.
 */
export interface SceneCode { id: string; component: string }
export interface TypecheckReport {
  /** false — проверка не выполнялась (нет типов React/набора); код не блокируется, причина в note. */
  available: boolean;
  ok: boolean;
  errors: Record<string, string[]>;
  note?: string;
  ms: number;
}

/** Типы React: в образе production @types/react может отсутствовать — тогда проверка честно сообщает о недоступности. */
function reactTypes(root: string): string | undefined {
  const p = path.join(root, 'node_modules/@types/react/index.d.ts');
  if (existsSync(p)) return p;
  try { return createRequire(path.join(root, 'package.json')).resolve('@types/react/index.d.ts'); } catch { return undefined; }
}

const KIT_RE = /^src\/[\w/.-]+\.tsx$/;
const MAX_PER_SCENE = 6;

export function typecheckScenes(scenes: SceneCode[], opts: { kitModule?: string; root?: string } = {}): TypecheckReport {
  const t0 = Date.now();
  const root = opts.root ?? PROJECT_ROOT;
  const kitRel = opts.kitModule && KIT_RE.test(opts.kitModule) && !opts.kitModule.includes('..') ? opts.kitModule : 'src/gptnative/kit.tsx';
  const kit = path.join(root, kitRel);
  const react = reactTypes(root);
  if (!existsSync(kit) || !react) return { available: false, ok: true, errors: {}, note: !react ? 'нет типов React (@types/react) — семантическая проверка пропущена' : `нет модуля набора ${kitRel}`, ms: Date.now() - t0 };

  // сцены — виртуальные файлы в памяти; разобранные файлы библиотек и набора кешируются на процесс (повторная проверка — доли секунды)
  const dir = path.join(os.tmpdir(), 'cf09-tc-virtual');
  const files = new Map<string, { id: string; text: string }>();
  for (const s of scenes) if (/^[\w-]{1,40}$/.test(s.id)) files.set(path.join(dir, `${s.id}.tsx`), { id: s.id, text: s.component });
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX, strict: false, noImplicitAny: false, strictNullChecks: false, skipLibCheck: true, noEmit: true,
    allowImportingTsExtensions: true, esModuleInterop: true, types: [], lib: ['lib.es2023.d.ts', 'lib.dom.d.ts'],
    paths: { '@cf/kit': [kit], react: [react], 'react/jsx-runtime': [path.join(path.dirname(react), 'jsx-runtime.d.ts')], remotion: [path.join(root, 'node_modules/remotion')] },
  };
  const host = ts.createCompilerHost(options);
  const base = host.getSourceFile.bind(host);
  host.getSourceFile = (name, lang, onError) => {
    const v = files.get(path.resolve(name));
    if (v) return ts.createSourceFile(name, v.text, lang, true, ts.ScriptKind.TSX);
    const hit = SF_CACHE.get(name);
    if (hit) return hit;
    const sf = base(name, lang, onError);
    if (sf) SF_CACHE.set(name, sf);
    return sf;
  };
  const baseExists = host.fileExists.bind(host);
  host.fileExists = (f) => files.has(path.resolve(f)) || baseExists(f);
  const baseRead = host.readFile.bind(host);
  host.readFile = (f) => files.get(path.resolve(f))?.text ?? baseRead(f);
  const program = ts.createProgram({ rootNames: [...files.keys()], options, host });
  const errors: Record<string, string[]> = {};
  for (const [f, { id }] of files) {
    const sf = program.getSourceFile(f);
    if (!sf) continue;
    const diags = [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)];
    const list = diags.slice(0, MAX_PER_SCENE).map((d) => {
      const line = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : 0;
      return `строка ${line}: TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, ' ').replace(/\s+/g, ' ').slice(0, 300)}`;
    });
    if (list.length) errors[id] = list.map((x) => `не прошла проверку типов API набора: ${x}`);
  }
  return { available: true, ok: Object.keys(errors).length === 0, errors, ms: Date.now() - t0 };
}

/** Кеш разобранных файлов (lib, @types/react, remotion, набор). Сбрасывается перезапуском процесса — то есть при обновлении кода. */
const SF_CACHE = new Map<string, ts.SourceFile>();

// CLI: node dist/gptnative/typecheck.js <распакованный каталог пакета | scenes.json>  (тот же код, что на Railway; без сети и GPT)
if (process.argv[1] && /typecheck\.(js|ts)$/.test(process.argv[1])) {
  const arg = process.argv[2];
  if (!arg) { console.error('Использование: typecheck <каталог распакованного пакета | scenes.json> [kitModule]'); process.exit(2); }
  const file = existsSync(path.join(arg, 'scenes.json')) ? path.join(arg, 'scenes.json') : arg;
  const scenes = JSON.parse(readFileSync(file, 'utf8')) as SceneCode[];
  let kitModule = process.argv[3];
  const man = path.join(path.dirname(file), 'manifest.json');
  if (!kitModule && existsSync(man)) { try { kitModule = (JSON.parse(readFileSync(man, 'utf8')) as { kitModule?: string }).kitModule; } catch { /* по умолчанию */ } }
  const r = typecheckScenes(scenes, kitModule ? { kitModule } : {});
  if (!r.available) { console.log(`TYPECHECK_UNAVAILABLE: ${r.note}`); process.exit(4); }
  for (const [id, e] of Object.entries(r.errors)) for (const x of e) console.log(`${id}: ${x}`);
  console.log(r.ok ? `TYPECHECK_OK: ${scenes.length} сцен (${r.ms} мс)` : `TYPECHECK_FAIL: сцен с ошибками ${Object.keys(r.errors).length} из ${scenes.length}`);
  process.exit(r.ok ? 0 : 1);
}

/**
 * Единая бесплатная проверка кода сцен перед отправкой исполнителю: AST (безопасность) + типы API набора (CF-09.8.2).
 * Типы проверяются, только когда AST чист — небезопасный код компилятору не передаётся.
 */
export function sceneCodeErrors(scenes: SceneCode[], kitModule: string | undefined, validate: (code: string) => { ok: boolean; errors: string[] }, log?: (s: string) => void): Record<string, string[]> {
  const errs: Record<string, string[]> = {};
  for (const s of scenes) { const v = validate(s.component); if (!v.ok) errs[s.id] = v.errors; }
  if (Object.keys(errs).length) return errs;
  const tc = typecheckScenes(scenes, kitModule ? { kitModule } : {});
  if (!tc.available) log?.(`cf09: ${tc.note}`);
  return tc.errors;
}
