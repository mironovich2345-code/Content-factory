import { readFileSync } from 'node:fs';
import path from 'node:path';
import { bundle } from '@remotion/bundler';
import { renderMedia, renderStill, selectComposition } from '@remotion/renderer';

/**
 * CF-09: дочерний процесс рендера. Запускается ТОЛЬКО внутри песочницы (src/gptnative/sandbox.ts):
 * без сети, без секретов, под непривилегированным пользователем. Аргумент — job.json в рабочем каталоге.
 */
interface Job { kit?: string; workDir: string; projectRoot: string; mode: 'stills' | 'video'; frames?: { frame: number; out: string }[]; out?: string; scale?: number; concurrency?: number }
const job = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as Job;
const exe = process.env.REMOTION_BROWSER_EXECUTABLE || null;
const serveUrl = await bundle({
  entryPoint: path.join(job.workDir, 'entry.tsx'),
  outDir: path.join(job.workDir, 'bundle'),
  webpackOverride: (c) => ({
    ...c,
    resolve: {
      ...c.resolve,
      modules: [path.join(job.projectRoot, 'node_modules'), ...(c.resolve?.modules ?? [])],
      extensionAlias: { '.js': ['.tsx', '.ts', '.js'] },
      alias: { ...(c.resolve?.alias as Record<string, string> | undefined), '@cf/kit': path.join(job.projectRoot, /^src\/[\w/.-]+\.tsx$/.test(job.kit ?? '') && !(job.kit ?? '').includes('..') ? job.kit! : 'src/gptnative/kit.tsx'), '@cf/runtime': path.join(job.projectRoot, 'src/gptnative/runtime.tsx') },
    },
  }),
});
const composition = await selectComposition({ serveUrl, id: 'GptNative', browserExecutable: exe, chromiumOptions: {} });
if (job.mode === 'stills') {
  for (const f of job.frames ?? []) {
    await renderStill({ composition, serveUrl, output: f.out, frame: Math.min(f.frame, composition.durationInFrames - 1), browserExecutable: exe, chromiumOptions: {}, scale: job.scale ?? 0.5 });
  }
} else {
  await renderMedia({ composition, serveUrl, codec: 'h264', crf: 20, pixelFormat: 'yuv420p', outputLocation: job.out!, concurrency: job.concurrency ?? 2, timeoutInMilliseconds: 120_000, browserExecutable: exe, chromiumOptions: {} });
}
console.log(`OK ${composition.durationInFrames}`);
