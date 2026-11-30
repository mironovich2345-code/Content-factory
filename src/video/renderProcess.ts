import { existsSync } from 'node:fs';
import path from 'node:path';
import type { ChildMessage, RenderSpec, RenderStage } from './renderJob.js';

/**
 * Дочерний процесс рендера. Запускается сервером (renderRunner.ts) в отдельной группе процессов, получает
 * задание по IPC, сообщает этапы и прогресс, после ответа завершается. Вся память (Node, webpack, Chromium,
 * кодировщик) освобождается вместе с процессом; при ошибке или тайм-ауте сервер убивает всю группу.
 */

const send = (m: ChildMessage) => process.send?.(m);
let stage: RenderStage = 'prepare';
let lastFrame = 0;
const setStage = (s: RenderStage, detail?: string) => {
  stage = s;
  send({ type: 'stage', stage: s, detail });
};

async function run(spec: RenderSpec): Promise<void> {
  const started = Date.now();
  setStage('prepare');
  const { openBrowser, renderMedia, selectComposition } = await import('@remotion/renderer');

  let serveUrl: string;
  const bundleStart = Date.now();
  if (spec.bundleDir && existsSync(path.join(spec.bundleDir, 'index.html'))) {
    setStage('bundle', 'готовая сборка из образа');
    serveUrl = spec.bundleDir;
  } else {
    setStage('bundle', 'webpack');
    const { getBundle } = await import('./render.js');
    serveUrl = await getBundle();
  }
  const bundleMs = Date.now() - bundleStart;

  const browserStart = Date.now();
  setStage('browser');
  const chromiumOptions = spec.gl === 'default' ? {} : { gl: spec.gl };
  const browser = await openBrowser('chrome', { browserExecutable: spec.browserExecutable ?? null, chromiumOptions, logLevel: 'error' });
  try {
    const composition = await selectComposition({
      serveUrl,
      id: spec.compositionId,
      inputProps: spec.inputProps,
      puppeteerInstance: browser,
      timeoutInMilliseconds: spec.frameTimeoutMs,
      logLevel: 'error',
    });
    const browserMs = Date.now() - browserStart;
    const [from, to] = spec.frameRange ?? [0, composition.durationInFrames - 1];
    const total = to - from + 1;
    setStage('frames', `${total} кадров`);
    let lastSent = 0;
    let encodingAnnounced = false;
    await renderMedia({
      composition,
      serveUrl,
      codec: 'h264',
      crf: 20,
      pixelFormat: 'yuv420p',
      outputLocation: spec.out,
      inputProps: spec.inputProps,
      frameRange: spec.frameRange ?? null,
      concurrency: spec.concurrency,
      timeoutInMilliseconds: spec.frameTimeoutMs,
      puppeteerInstance: browser,
      chromiumOptions,
      logLevel: 'error',
      overwrite: true,
      onProgress: ({ renderedFrames, encodedFrames, stitchStage }) => {
        lastFrame = from + renderedFrames;
        if (renderedFrames >= total && !encodingAnnounced) {
          encodingAnnounced = true;
          setStage('encoding');
        }
        const now = Date.now();
        if (now - lastSent >= 1000 || encodedFrames >= total) {
          lastSent = now;
          send({ type: 'progress', rendered: renderedFrames, encoded: encodedFrames, total, stitchStage });
        }
      },
    });
    send({ type: 'done', ms: Date.now() - started, frames: total, bundleMs, browserMs });
  } finally {
    await browser.close({ silent: true }).catch(() => {});
  }
}

process.once('message', (spec: RenderSpec) => {
  run(spec)
    .then(() => setTimeout(() => process.exit(0), 50))
    .catch((e: unknown) => {
      send({ type: 'error', message: (e as Error)?.message ?? String(e), stage, lastFrame });
      setTimeout(() => process.exit(1), 50);
    });
});
