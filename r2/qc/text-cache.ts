import { metadata, beginBuild, retain, recordSize } from './cache-lease.js';
export { releaseBundle } from './cache-lease.js';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../../', import.meta.url));
const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
function fingerprint(files: string[]) {
  const hash = createHash('sha256');
  for (const file of files) hash.update(JSON.stringify([file, digest(readFileSync(file))]));
  return hash.digest('hex');
}
function tree(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => {
      const path = join(dir, e.name);
      if (e.isDirectory()) return tree(path);
      if (!e.isFile()) throw Error('Unexpected bundle entry');
      return [path];
    })
    .sort();
}

// The worker and bundler options are inputs too. No layer, browser state or result is cached.
function buildKey(root: string) {
  const files = [
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'node_modules/.package-lock.json',
    'r2/qc/tsconfig.json',
  ]
    .map((p) => join(root, p))
    .filter((f) => statSync(f, { throwIfNoEntry: false })?.isFile());
  for (const folder of ['r2/mg', 'r2/qc']) {
    const dir = join(root, folder);
    for (const name of readdirSync(dir).sort())
      if (name.endsWith('.ts') || name.endsWith('.tsx')) files.push(join(dir, name));
  }
  return digest(
    JSON.stringify([
      process.version,
      process.platform,
      process.arch,
      process.env.NODE_ENV,
      process.env.BROWSERSLIST_ENV,
      process.env.R1_BROWSER,
      process.cwd(),
      fingerprint(files),
    ]),
  );
}

async function compile(root: string, outDir: string) {
  const { bundle } = await import('@remotion/bundler');
  const inputs = new Set<string>();
  await bundle({
    entryPoint: join(root, 'r2/qc/text-frame.tsx'),
    publicDir: null,
    enableCaching: false,
    outDir,
    webpackOverride: (c) => ({
      ...c,
      resolve: { ...c.resolve, extensionAlias: { '.js': ['.tsx', '.ts', '.js'] } },
      plugins: [
        ...(c.plugins ?? []),
        {
          apply(compiler) {
            compiler.hooks.afterCompile.tap('TextInputs', (compilation) => {
              for (const file of compilation.fileDependencies)
                if (statSync(file, { throwIfNoEntry: false })?.isFile()) inputs.add(resolve(file));
            });
          },
        },
      ],
    }),
  });
  if (!inputs.size) throw Error('Missing webpack dependencies');
  return [...inputs].sort();
}

// The cold build only discovers its actual dependency list after compilation.
// Snapshot installed inputs beforehand, excluding generated caches. ctime and
// inode also catch a write followed by restoration of the original bytes.
function snapshot(root: string) {
  const inputs = new Map<string, string>();
  function visit(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.isDirectory() && entry.name !== '.cache') visit(file);
      if (entry.isFile()) inputs.set(file, revision(file));
    }
  }
  visit(resolve(root, 'node_modules'));
  for (const folder of ['.', 'r2/mg', 'r2/qc']) {
    const dir = resolve(root, folder);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !/\.(js|jsx|ts|tsx|json)$/.test(entry.name)) continue;
      const file = join(dir, entry.name);
      inputs.set(file, revision(file));
    }
  }
  return inputs;
}
function revision(file: string) {
  const s = statSync(file, { bigint: true });
  return [s.dev, s.ino, s.ctimeNs, s.size, digest(readFileSync(file))].join(':');
}

export async function textBundle(root = project, build = compile, { budgetBytes = 256 * 1024 ** 2 } = {}) {
  if (!Number.isSafeInteger(budgetBytes) || budgetBytes < 0) throw Error('Invalid text cache budget');
  const cache = join(root, 'node_modules/.cache/r2-text');
  const key = buildKey(root);
  const pointer = join(cache, key + '.json');
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  const hit = metadata(cache, () => {
    let valid: string | undefined;
    try {
      const m = JSON.parse(readFileSync(pointer, 'utf8'));
      const dir = join(cache, m.generation, 'dist');
      if (
        /^build-[a-zA-Z0-9]{6}$/.test(m.generation) &&
        m.files.length &&
        m.inputs === fingerprint(m.files) &&
        m.output === fingerprint(tree(dir))
      )
        valid = dir;
    } catch {
      // Missing dependencies or damage require a new compilation.
    }
    return valid ? retain(valid, cache, budgetBytes) : undefined;
  });
  if (hit) return hit;
  const { generation, close } = beginBuild(cache);
  const dir = join(generation, 'dist');
  try {
    const before = snapshot(root);
    const files = await build(root, dir);
    const outputs = tree(dir);
    const manifest = {
      generation: generation.slice(cache.length + 1),
      files,
      inputs: fingerprint(files),
      output: fingerprint(outputs),
    };
    const temp = join(generation, 'manifest.json');
    writeFileSync(temp, JSON.stringify(manifest));
    return metadata(cache, () => {
      if (buildKey(root) !== key || files.some((file) => before.get(resolve(file)) !== revision(file)))
        throw Error('Text dependencies changed during compilation');
      recordSize(generation, outputs);
      // Complete cleanup before other readers can discover this generation.
      rmSync(join(generation, 'building'));
      renameSync(temp, pointer);
      try {
        return retain(dir, cache, budgetBytes);
      } catch (error) {
        rmSync(pointer, { force: true });
        throw error;
      }
    });
  } catch (error) {
    metadata(cache, () => rmSync(generation, { recursive: true, force: true }));
    throw error;
  } finally {
    close();
  }
}
