import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { measureLoudness, muxNormalized } from './audio.js';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { extractFrames } from '../qc/frames.js';
import { buildVoiceTrack } from '../production/mix.js';
import { packTgz, safeUnpack } from './pack.js';
import { renderStills, renderVideoFile, type RenderEnv } from './render.js';
import { sandboxAvailable } from './sandbox.js';
import { MaterialsSchema, ScenePackageSchema } from './types.js';
import { validateComponent } from './validate.js';

const run = promisify(execFile);
export const SCENES_ALLOWED = /^(manifest\.json|materials\.json|scenes\.json|scenes\/?|scenes\/[\w-]+\.tsx|audio\/?|audio\/[\w.-]+\.wav)$/;

export interface ExecutorResult { ok: boolean; resultTgz: string; mp4?: string; error?: string }

/**
 * CF-09.4: внешний изолированный исполнитель. БЕЗ ключей API, секретов и доступа к production.
 * Берёт пакет «сцены + материалы» от Railway, рендерит контрольные кадры или итоговый MP4 с озвучкой и
 * возвращает архив кадров (JPEG) для GPT-QC. Код сцен повторно проверяется AST-проверкой перед рендером.
 * Изоляция: unshare, если доступен; иначе — только в одноразовом контейнере без сети (CF09_EXECUTOR_CONTAINER=1);
 * при секретах в окружении исполнитель отказывается работать.
 */
export async function executePackage(pkgTgz: string, outDir: string, opts: { log?: (s: string) => void; browser?: string } = {}): Promise<ExecutorResult> {
  const log = opts.log ?? (() => {});
  const work = path.join(outDir, 'work');
  rmSync(work, { recursive: true, force: true });
  const pkg = path.join(work, 'pkg');
  await safeUnpack(pkgTgz, pkg, SCENES_ALLOWED);
  const man = JSON.parse(readFileSync(path.join(pkg, 'manifest.json'), 'utf8')) as { experimental?: boolean; universe?: string; id: string; version: number; want: 'stills' | 'final'; frames: { name: string; frame: number; t: number; sceneId: string }[] };
  const m = MaterialsSchema.parse(JSON.parse(readFileSync(path.join(pkg, 'materials.json'), 'utf8')));
  const scenes = ScenePackageSchema.shape.scenes.parse(JSON.parse(readFileSync(path.join(pkg, 'scenes.json'), 'utf8')));
  const tag = `${man.id}-v${man.version}-${man.want}`;
  const resultTgz = path.join(outDir, `cf09-frames-${tag}.tgz`);
  const res = path.join(work, 'result');
  mkdirSync(path.join(res, 'frames'), { recursive: true });
  const finishFail = async (error: string): Promise<ExecutorResult> => {
    // CF-09.8.2: начало сообщения важнее хвоста (выдержку строк с ошибкой уже сделал render.ts)
    writeFileSync(path.join(res, 'error.txt'), error.slice(0, 2400));
    writeFileSync(path.join(res, 'manifest.json'), JSON.stringify({ id: man.id, version: man.version, want: man.want, ok: false }));
    await packTgz(res, resultTgz, ['manifest.json', 'error.txt']);
    return { ok: false, resultTgz, error };
  };
  for (const s of scenes) { const v = validateComponent(s.component); if (!v.ok) return finishFail(`сцена ${s.id} не прошла проверку кода: ${v.errors[0]}`); }

  const sb = await sandboxAvailable();
  if (!sb.ok && process.env['CF09_EXECUTOR_CONTAINER'] !== '1') throw new Error('нет unshare: запускайте исполнитель в одноразовом контейнере без сети и секретов с CF09_EXECUTOR_CONTAINER=1');
  const renderEnv: RenderEnv = { hideDirs: [], hideFiles: [], workDir: path.join(work, 'sandbox'), browser: opts.browser ?? process.env['REMOTION_BROWSER_EXECUTABLE'], direct: !sb.ok };
  log(`${tag}: рендер ${sb.ok ? 'в unshare-песочнице' : 'в контейнере (без unshare)'}`);

  const jpg = (png: string, out: string) => run('ffmpeg', ['-v', 'error', '-y', '-i', png, '-vf', 'scale=540:-2', '-q:v', '5', out], { timeout: 60_000 });
  let mp4: string | undefined;
  const t0 = Date.now();
  let videoInfo: { videoSha256: string; videoBytes: number; lufs?: number; truePeakDb?: number } | undefined;
  if (man.want === 'stills') {
    const st = await renderStills(renderEnv, m, scenes, man.frames.map((f) => ({ frame: f.frame, name: f.name })));
    if (!st.ok) return finishFail(`рендер контрольных кадров не удался: ${st.error ?? '?'}`);
    for (let i = 0; i < man.frames.length; i++) await jpg(st.files[i]!, path.join(res, 'frames', `${man.frames[i]!.name}.jpg`));
  } else {
    const raw = path.join(work, 'silent.mp4');
    const r = await renderVideoFile(renderEnv, m, scenes, raw);
    if (!r.ok) return finishFail(`рендер видео не удался: ${r.error ?? '?'}`);
    mp4 = path.join(outDir, `${man.id}-v${man.version}${man.experimental ? '-EXPERIMENTAL' : ''}.mp4`);
    if (man.experimental) writeFileSync(path.join(outDir, `${man.id}-v${man.version}-EXPERIMENTAL.txt`), 'ЭКСПЕРИМЕНТАЛЬНЫЙ ролик: QC не пройден. Только для ручной оценки. Автоматическая публикация запрещена.\n');
    const voices = m.lines.filter((l) => l.audio && existsSync(path.join(pkg, l.audio))).map((l) => ({ file: path.join(pkg, l.audio!), atSec: l.startSec }));
    if (voices.length) {
      const track = await buildVoiceTrack(voices, m.totalSec, path.join(work, 'voice'));
      await muxNormalized(raw, track, mp4);
    } else copyFileSync(raw, mp4);
    const fs = await extractFrames(mp4, man.frames.map((f) => ({ t: f.t, reason: f.name })), path.join(work, 'vframes'));
    fs.forEach((f, i) => copyFileSync(f.jpg, path.join(res, 'frames', `${man.frames[i]!.name}.jpg`)));
    // CF-09.7: готовый MP4 едет в результате; контрольная сумма — в манифесте и привязывается Railway к результату QC
    const bytes = readFileSync(mp4);
    copyFileSync(mp4, path.join(res, 'video.mp4'));
    videoInfo = { videoSha256: createHash('sha256').update(bytes).digest('hex'), videoBytes: bytes.length };
    try { const l = await measureLoudness(mp4); if (Number.isFinite(l.lufs)) { videoInfo.lufs = l.lufs; videoInfo.truePeakDb = l.truePeakDb; } } catch { /* измерение необязательно */ }
  }
  writeFileSync(path.join(res, 'manifest.json'), JSON.stringify({ id: man.id, version: man.version, want: man.want, ok: true, renderSec: Math.round((Date.now() - t0) / 100) / 10, ...(videoInfo ?? {}) }));
  await packTgz(res, resultTgz, ['manifest.json', 'frames', ...(videoInfo ? ['video.mp4'] : [])]);
  log(`${tag}: готово → ${resultTgz}${mp4 ? `; видео ${mp4}` : ''} (кадров ${readdirSync(path.join(res, 'frames')).length})`);
  return { ok: true, resultTgz, ...(mp4 ? { mp4 } : {}) };
}

// CLI: node dist/gptnative/executor.js <пакет.tgz> <каталог вывода>
if (process.argv[1] && /executor\.(js|ts)$/.test(process.argv[1])) {
  const [pkg, out] = process.argv.slice(2);
  if (!pkg || !out) { console.error('Использование: executor <cf09-scenes-….tgz> <каталог вывода>'); process.exit(2); }
  mkdirSync(path.resolve(out), { recursive: true });
  executePackage(path.resolve(pkg), path.resolve(out), { log: console.log }).then((r) => { console.log(r.ok ? `ГОТОВО: архив кадров ${path.basename(r.resultTgz)} (вернётся к боту автоматически агентом или вручную)` : `ОШИБКА РЕНДЕРА (архив с описанием ошибки тоже можно отправить боту): ${r.resultTgz}\n${r.error}`); process.exit(r.ok ? 0 : 1); }).catch((e) => { console.error((e as Error).message); process.exit(3); });
}
