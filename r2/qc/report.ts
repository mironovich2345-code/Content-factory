import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseLayer } from '../mg/model.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Config, chromium, issue, status, type Finding } from './config.js';
import { inspectScene, type Mark } from './scene.js';
import { inspectMedia, run } from './media.js';

function contacts(video: string, dir: string, frames: number, fps: number, marks: Mark[], threshold: number) {
  const file = resolve(video);
  const input = ['-protocol_whitelist', 'file', '-i', file, '-map', '0:V:0', '-an'];
  const changes = run('ffmpeg', [
    ...input,
    '-vf',
    `scale=160:90,select='gt(scene,${threshold})',metadata=print:file='pipe\\:1'`,
    '-f',
    'null',
    '-',
  ]).toString();
  for (const m of changes.matchAll(/pts_time:([\d.]+)/g))
    marks.push({ time: Number(m[1]), label: 'Смена кадра' });
  const index = new Map<number, Set<string>>();
  for (const { time, label } of marks) {
    const frame = Math.max(0, Math.min(frames - 1, Math.ceil(time * fps - 1e-7)));
    if (!index.has(frame)) index.set(frame, new Set());
    index.get(frame)!.add(label);
  }
  const rows = [...index.keys()].sort((a, b) => a - b);
  const sheets = [];
  for (let i = 0; i < rows.length; i += 16) {
    const group = rows.slice(i, i + 16);
    const name = 'contact-' + (1 + i / 16) + '.png';
    const sel = group.map((n) => 'eq(n,' + n + ')').join('+');
    const cols = Math.min(group.length, 4);
    const vf = `select='${sel}',scale=270:480:force_original_aspect_ratio=decrease,pad=270:480:(ow-iw)/2:(oh-ih)/2,tile=${cols}x${Math.ceil(group.length / cols)}:margin=6:padding=6:color=0x313346`;
    const png = run('ffmpeg', [
      ...input,
      '-vf',
      vf,
      '-frames:v',
      '1',
      '-c:v',
      'png',
      '-f',
      'image2pipe',
      'pipe:1',
    ]);
    if (!png.length) throw Error('Не получены кадры');
    writeFileSync(join(dir, name), png);
    sheets.push({ name, frames: group.map((frame) => ({ frame, labels: [...index.get(frame)!] })) });
  }
  return sheets;
}
export interface Job {
  video?: string;
  scene?: string;
  out: string;
  config?: unknown;
}
export function check(job: Job) {
  const config = Config.parse(job.config ?? {});
  const issues: Finding[] = [],
    marks: Mark[] = [];
  mkdirSync(job.out, { recursive: true });
  if (!job.scene && !job.video) throw Error('Укажите сцену или видео');
  let measured = false;
  if (job.scene) {
    try {
      const raw = JSON.parse(readFileSync(job.scene, 'utf8'));
      const scene = inspectScene(raw, config);
      if (status(scene.issues) !== 'FAIL') {
        const layer = parseLayer(raw, config.fps);
        try {
          const result = spawnSync(
            process.execPath,
            ['--import', 'tsx', fileURLToPath(new URL('./text-worker.ts', import.meta.url))],
            {
              input: JSON.stringify(layer),
              encoding: 'utf8',
              timeout: 60000,
              maxBuffer: 4 * 1024 * 1024,
            },
          );
          if (result.status !== 0) throw result.error ?? Error(result.stderr.slice(0, 500));
          const hits: [string, string][] = JSON.parse(result.stdout);
          for (const [id, detail] of hits)
            issues.push(
              issue(
                'TEXT_CLIPPED',
                'Текст не помещается: ' + detail,
                'Проверьте размеры блока и шрифт.',
                0,
                layer.duration,
                'FAIL',
                id,
              ),
            );
          measured = true;
        } catch (error) {
          issues.push(issue('TEXT_CHECK_FAILED', String(error), 'Проверьте Chromium и зависимости стенда.'));
        }
      }
      issues.push(...scene.issues);
      marks.push(...scene.marks);
      if (scene.duration) {
        if (
          config.duration !== undefined &&
          Math.abs(config.duration - scene.duration) > config.frameTolerance / config.fps
        )
          issues.push(
            issue(
              'SCENE_DURATION',
              'Длительность задания и сцены расходятся',
              'Проверьте конфигурацию.',
              0,
              scene.duration,
            ),
          );
        config.duration ??= scene.duration;
      }
    } catch (e) {
      issues.push(
        issue(
          'SCENE_READ',
          'Не удалось проверить JSON: ' + String(e),
          'Проверьте путь, синтаксис и кодировку.',
        ),
      );
    }
  }
  const media = job.video ? inspectMedia(job.video, config) : undefined;
  if (media) issues.push(...media.issues);
  const m = media?.metrics;
  let sheets: ReturnType<typeof contacts> = [];
  if (job.video && m?.frames && m.fps) {
    marks.push({ time: 0, label: 'Начало' }, { time: (m.frames - 1) / m.fps, label: 'Конец' });
    for (const i of issues) {
      marks.push({ time: i.start, label: i.code });
      if (i.end > i.start)
        marks.push({ time: (i.start + i.end) / 2, label: i.code }, { time: i.end, label: i.code + ' конец' });
    }
    try {
      sheets = contacts(job.video, job.out, m.frames, m.fps, marks, config.sceneThreshold);
    } catch (e) {
      issues.push(
        issue(
          'CONTACT_SHEET',
          'Не удалось извлечь кадры: ' + String(e),
          'Проверьте FFmpeg и доступность файла.',
          0,
          m.duration,
          'WARNING',
        ),
      );
    }
  }
  const report = {
    status: status(issues),
    video: job.video,
    scene: job.scene,
    config,
    metrics: m,
    issues,
    chromium: measured ? chromium.slice(2) : chromium,
    textMeasured: measured,
    sheets,
  };
  const lines = [
    '# QC · ' + report.status,
    '',
    job.video ?? 'Только JSON',
    job.scene ?? 'Без сцены',
    '',
    m
      ? `${m.width ?? '?'}×${m.height ?? '?'} · ${m.fps ?? '?'} FPS · ${m.frames ?? '?'} кадров · ${m.duration ?? '?'} с · ${m.codec ?? '?'} · аудио ${m.audio ? 'есть' : 'нет'}`
      : '',
    '',
    '## Диагностика',
    '',
  ];
  if (!issues.length) lines.push('Технических дефектов в выполненных проверках не найдено.');
  for (const i of issues)
    lines.push(
      `- **${i.severity} · ${i.code}** · ${i.start.toFixed(3)}–${i.end.toFixed(3)} с ${i.id ?? ''} — ${i.description.replaceAll('<', '&lt;')} ${i.fix}`,
    );
  if (config.decorations.length)
    lines.push('', 'Фоновые элементы вне эвристики перекрытий и движения: ' + config.decorations.join(', '));
  if (config.allow.length)
    lines.push(
      '',
      '## Разрешённые интервалы',
      '',
      ...config.allow.map((a) => `- ${a.type} · ${a.start}–${a.end} с — ${a.reason}`),
    );
  lines.push('', '## Требуют Chromium, не проверялись', '', ...report.chromium.map((v) => '- ' + v));
  for (const sheet of sheets)
    lines.push(
      '',
      '![' + sheet.name + '](' + sheet.name + ')',
      '',
      ...sheet.frames.map((f) => '- Кадр ' + f.frame + ' — ' + f.labels.join(', ')),
    );
  writeFileSync(join(job.out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  writeFileSync(join(job.out, 'report.md'), lines.join('\n') + '\n');
  return report;
}
