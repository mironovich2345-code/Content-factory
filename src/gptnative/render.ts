import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../config/env.js';
import { prepareWorkDir, runDirect, runSandboxed } from './sandbox.js';
import { errorExcerpt } from './diagnose.js';
import { universeOf } from './universe.js';
import { writeWorkspace } from './workspace.js';
import type { Materials, SceneDef } from './types.js';

/** CF-09: рендер сцен GPT только в песочнице. Возвращает пути файлов; ошибки сборки/исполнения — текстом для GPT-редактора. */
export interface RenderEnv {
  /** Каталоги с секретами/данными, закрываемые в песочнице (CF_DATA_DIR и др.). */
  hideDirs: string[];
  hideFiles: string[];
  workDir: string;
  browser?: string;
  /** Предел времени исполнения, с (по умолчанию 1500). */
  wallSec?: number;
  /** Только внешний исполнитель CF-09.4 в одноразовом контейнере: без unshare (см. runDirect). */
  direct?: boolean;
}

/** В образе — скомпилированный dist (tsx там нет); при разработке — исходник через tsx. */
const childArgv = (job: string): string[] => {
  const js = path.join(PROJECT_ROOT, 'dist/gptnative/renderChild.js');
  return existsSync(js) ? ['node', js, job] : ['node', '--import', 'tsx', path.join(PROJECT_ROOT, 'src/gptnative/renderChild.ts'), job];
};

const sandboxBase = (e: RenderEnv, job: object, kit: string) => {
  if (!e.direct) prepareWorkDir(e.workDir); else mkdirSync(e.workDir, { recursive: true });
  writeFileSync(path.join(e.workDir, 'job.json'), JSON.stringify({ workDir: e.workDir, projectRoot: PROJECT_ROOT, kit, ...job }));
  if (!e.direct) prepareWorkDir(e.workDir);
  return {
    workDir: e.workDir, projectRoot: PROJECT_ROOT, hideDirs: e.hideDirs, hideFiles: e.hideFiles, cpuSec: (e.wallSec ?? 1500) * 4, wallSec: e.wallSec ?? 1500, fileMb: 600,
    env: { ...(e.browser ? { REMOTION_BROWSER_EXECUTABLE: e.browser } : {}), NODE_OPTIONS: '--max-old-space-size=2048' },
    argv: childArgv(path.join(e.workDir, 'job.json')),
  };
};

export interface StillsResult { ok: boolean; files: string[]; error?: string; ms: number }

export async function renderStills(e: RenderEnv, m: Materials, scenes: SceneDef[], frames: { frame: number; name: string }[], scale = 0.5): Promise<StillsResult> {
  writeWorkspace(e.workDir, m, scenes);
  const dir = path.join(e.workDir, 'stills');
  mkdirSync(dir, { recursive: true });
  const list = frames.map((f) => ({ frame: f.frame, out: path.join(dir, `${f.name}.png`) }));
  const r = await (e.direct ? runDirect : runSandboxed)({ ...sandboxBase(e, { mode: 'stills', frames: list, scale }, universeOf(m).kitModule) });
  const files = list.map((f) => f.out).filter((f) => existsSync(f));
  return { ok: r.code === 0 && files.length === list.length, files, ms: r.ms, ...(r.code === 0 ? {} : { error: errorExcerpt(r.output) }) };
}

export async function renderVideoFile(e: RenderEnv, m: Materials, scenes: SceneDef[], out: string): Promise<{ ok: boolean; error?: string; ms: number }> {
  writeWorkspace(e.workDir, m, scenes);
  // песочница пишет только в свой рабочий каталог; готовый файл копируется наружу уже вне изоляции
  const inner = path.join(e.workDir, 'out', 'video.mp4');
  mkdirSync(path.dirname(inner), { recursive: true });
  rmSync(inner, { force: true });
  const r = await (e.direct ? runDirect : runSandboxed)({ ...sandboxBase(e, { mode: 'video', out: inner }, universeOf(m).kitModule) });
  if (r.code === 0 && existsSync(inner)) {
    mkdirSync(path.dirname(out), { recursive: true });
    copyFileSync(inner, out);
    return { ok: true, ms: r.ms };
  }
  return { ok: false, ms: r.ms, error: errorExcerpt(r.output) };
}
