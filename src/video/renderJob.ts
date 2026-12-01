/**
 * Протокол между сервером и дочерним процессом рендера (IPC). Общий для renderProcess.ts и renderRunner.ts.
 */

export type RenderStage = 'prepare' | 'voice' | 'bundle' | 'browser' | 'frames' | 'encoding' | 'mix' | 'verify' | 'send';

export const STAGE_LABEL: Record<RenderStage, string> = {
  prepare: 'Подготовка ресурсов',
  voice: 'Озвучка',
  bundle: 'Сборка Remotion',
  browser: 'Запуск Chromium',
  frames: 'Рендер кадров',
  encoding: 'Кодирование',
  mix: 'Звук и монтаж',
  verify: 'Проверка видео',
  send: 'Отправка',
};

export const STAGE_ORDER: readonly RenderStage[] = ['prepare', 'voice', 'bundle', 'browser', 'frames', 'encoding', 'mix', 'verify', 'send'];
/** Этапы немого рендера (без озвучки и звукового монтажа). */
export const SILENT_STAGES: readonly RenderStage[] = STAGE_ORDER.filter((s) => s !== 'voice' && s !== 'mix');

/** Допустимые значения RENDER_GL. 'default' — без флагов --use-gl (выбор Chromium). */
export const GL_MODES = ['default', 'swangle', 'angle', 'swiftshader', 'egl'] as const;
export type GlMode = (typeof GL_MODES)[number];

export interface RenderSpec {
  compositionId: string;
  inputProps: Record<string, unknown>;
  out: string;
  /** Диапазон кадров [from, to] включительно; без него — весь ролик. */
  frameRange?: [number, number];
  concurrency: number;
  frameTimeoutMs: number;
  gl: GlMode;
  /** Каталог заранее собранного бандла Remotion (из Docker-образа). Пусто — сборка webpack в процессе. */
  bundleDir?: string;
  browserExecutable?: string;
}

export type ChildMessage =
  | { type: 'stage'; stage: RenderStage; detail?: string }
  | { type: 'progress'; rendered: number; encoded: number; total: number; stitchStage?: string }
  | { type: 'done'; ms: number; frames: number; bundleMs: number; browserMs: number }
  | { type: 'error'; message: string; stage: RenderStage; lastFrame: number };
