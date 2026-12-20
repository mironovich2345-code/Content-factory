import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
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

export async function textBundle(root = project, build = compile) {
  const cache = join(root, 'node_modules/.cache/r2-text');
  const key = buildKey(root);
  const pointer = join(cache, key + '.json');
  try {
    const m = JSON.parse(readFileSync(pointer, 'utf8'));
    const dir = join(cache, m.generation, 'dist');
    if (
      /^build-[a-zA-Z0-9]{6}$/.test(m.generation) &&
      m.files.length &&
      m.inputs === fingerprint(m.files) &&
      m.output === fingerprint(tree(dir))
    )
      return dir;
  } catch {
    // A missing dependency or damaged cache requires a new compilation, never a QC pass.
  }
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  const generation = mkdtempSync(join(cache, 'build-'));
  const dir = join(generation, 'dist');
  try {
    const files = await build(root, dir);
    if (buildKey(root) !== key) throw Error('Text sources changed during compilation');
    const manifest = {
      generation: generation.slice(cache.length + 1),
      files,
      inputs: fingerprint(files),
      output: fingerprint(tree(dir)),
    };
    const temp = join(generation, 'manifest.json');
    writeFileSync(temp, JSON.stringify(manifest));
    // Atomic publication. Other workers may still be serving an earlier generation.
    renameSync(temp, pointer);
    return dir;
  } catch (error) {
    rmSync(generation, { recursive: true, force: true });
    throw error;
  }
}
