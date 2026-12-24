import { diagnostics, short, markdown, reportBytes } from './diagnostics.js';
import { readJson } from '../mg/read-json.js';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Config, chromium, issue, status, type Finding } from './config.js';
import { localTime, placementGrid, sampleIndex, type Placement, type FrameGrid } from '../mg/grid.js';
import { sequenceWindow } from '../mg/timing.js';
import { inspectOnGrid, type Mark, type TextMeasurements } from './scene.js';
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
  for (const { time, label, frame: explicit } of marks) {
    const frame = Math.max(0, Math.min(frames - 1, explicit ?? Math.ceil(time * fps - 1e-7)));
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
  return runCheck(job);
}
// In this adapter video (if supplied) is the entire host, not a layer crop.
export function checkSequence(job: Job & { scene: string }, placement: Placement) {
  if (!job.scene || !placement) throw Error('Missing scene or placement');
  return runCheck(job, placement);
}
function runCheck(job: Job, placement?: Placement) {
  const config = Config.parse(job.config ?? {});
  let grid: FrameGrid | undefined;
  const sink = diagnostics(),
    issues = sink.issues,
    marks: Mark[] = [];
  mkdirSync(job.out, { recursive: true });
  if (!job.scene && !job.video) throw Error('Укажите сцену или видео');
  let measured = false,
    hidden = 0;
  function add(f: Finding) {
    sink.push({
      ...f,
      description: short(f.description),
      fix: short(f.fix),
      id: f.id ? short(f.id, 64) : undefined,
    });
  }
  if (placement) {
    try {
      grid = placementGrid(placement);
      if (job.config && typeof job.config === 'object' && 'fps' in job.config && config.fps !== grid.fps)
        throw Error('Conflicting FPS');
      config.fps = grid.fps;
      if (
        config.duration !== undefined &&
        sequenceWindow(0, config.duration, grid.fps).durationInFrames < grid.from + grid.durationInFrames
      )
        throw Error('Sequence extends beyond host duration');
    } catch (error) {
      grid = undefined;
      add(issue('SEQUENCE_INVALID', String(error), 'Проверьте t, dur и FPS хоста.'));
    }
  }
  if (job.scene && (!placement || grid)) {
    try {
      const raw = readJson(job.scene);
      const offset = grid ? grid.from / grid.fps - grid.phase : 0;
      function addLocal(f: Finding) {
        add({ ...f, start: f.start + offset, end: f.end + offset });
      }
      const scene = inspectOnGrid(
        raw,
        config,
        (layer) => {
          try {
            const result = spawnSync(
              process.execPath,
              ['--import', 'tsx', fileURLToPath(new URL('./text-worker.ts', import.meta.url))],
              {
                input: JSON.stringify({
                  layer,
                  grid: grid ?? { fps: config.fps, ...sequenceWindow(0, layer.duration, config.fps) },
                }),
                encoding: 'utf8',
                timeout: 60000,
                maxBuffer: 4 * 1024 * 1024,
              },
            );
            if (result.status !== 0) throw result.error ?? Error(result.stderr.slice(0, 500));
            const metrics: TextMeasurements = JSON.parse(result.stdout);
            for (const [id, detail, frame] of metrics.hits) {
              const hit = grid && frame !== undefined ? localTime(grid, frame) : undefined;
              addLocal(
                issue(
                  'TEXT_CLIPPED',
                  'Текст не помещается: ' + detail,
                  'Проверьте размеры блока и шрифт.',
                  hit ?? 0,
                  hit ?? layer.duration,
                  'FAIL',
                  id,
                ),
              );
            }
            measured = true;
            return metrics;
          } catch (error) {
            add(issue('TEXT_CHECK_FAILED', String(error), 'Проверьте Chromium и зависимости стенда.'));
          }
        },
        grid,
        placement?.dur,
      );
      scene.issues.forEach(addLocal);
      hidden += scene.hidden;
      if (grid) {
        const { from, durationInFrames, fps } = grid;
        const last = from + durationInFrames - 1;
        marks.push(
          { time: from / fps, frame: from, label: 'Sequence начало' },
          { time: last / fps, frame: last, label: 'Sequence последний кадр' },
        );
        for (const mark of scene.marks) {
          const frame = from + sampleIndex(grid, mark.time);
          if (frame <= last) marks.push({ time: frame / fps, frame, label: mark.label });
        }
      } else for (const mark of scene.marks) marks.push(mark);
      if (!placement && scene.duration) {
        if (
          config.duration !== undefined &&
          Math.abs(config.duration - scene.duration) > config.frameTolerance / config.fps
        )
          add(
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
      add(
        issue(
          'SCENE_READ',
          'Не удалось проверить JSON: ' + String(e),
          'Проверьте путь, синтаксис и кодировку.',
        ),
      );
    }
  }
  const media = job.video ? inspectMedia(job.video, config) : undefined;
  media?.issues.forEach(add);
  const m = media?.metrics;
  if (grid && m?.frames !== undefined && m.frames < grid.from + grid.durationInFrames)
    add(
      issue(
        'SEQUENCE_TRUNCATED',
        'Видео не содержит все кадры Sequence',
        'Проверьте длительность композиции.',
      ),
    );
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
      add(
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
    grid,
    video: job.video && short(job.video),
    scene: job.scene && short(job.scene),
    hiddenIssues: hidden + sink.hidden,
    truncated: false,
    config: {
      ...config,
      codec: short(config.codec),
      decorations: config.decorations.slice(0, 64).map((v) => short(v, 64)),
      allow: config.allow.slice(0, 64).map((a) => ({ ...a, reason: short(a.reason) })),
    },
    metrics: m && { ...m, codec: m.codec && short(m.codec), container: m.container && short(m.container) },
    issues,
    chromium: measured ? chromium.slice(2) : chromium,
    textMeasured: measured,
    sheets,
  };
  report.truncated =
    report.hiddenIssues > 0 ||
    (job.video?.length ?? 0) > 256 ||
    (job.scene?.length ?? 0) > 256 ||
    config.codec.length > 256 ||
    config.allow.length > 64 ||
    config.decorations.length > 64 ||
    config.allow.some((a) => a.reason.length > 256) ||
    config.decorations.some((v) => v.length > 64);
  // Never stringify an unbounded list of contact labels. Preserve actual sheets
  // on disk and announce any omissions in both formats.
  let available = reportBytes / 2;
  report.sheets = sheets.filter((sheet) => {
    available -= Buffer.byteLength(JSON.stringify(sheet, null, 2));
    if (available < 0) report.truncated = true;
    return available >= 0;
  });
  const lines = [
    '# QC · ' + report.status,
    '',
    ...(grid
      ? [
          `Sequence · ${grid.fps} FPS · from ${grid.from} · durationInFrames ${grid.durationInFrames} · phase ${grid.phase} с`,
        ]
      : []),
    markdown(job.video ?? 'Только JSON'),
    markdown(job.scene ?? 'Без сцены'),
    '',
    m
      ? `${m.width ?? '?'}×${m.height ?? '?'} · ${m.fps ?? '?'} FPS · ${m.frames ?? '?'} кадров · ${m.duration ?? '?'} с · ${markdown(m.codec ?? '?')} · аудио ${m.audio ? 'есть' : 'нет'}`
      : '',
    '',
    '## Диагностика',
    '',
  ];
  if (!issues.length && !report.hiddenIssues)
    lines.push('Технических дефектов в выполненных проверках не найдено.');
  for (const i of issues)
    lines.push(
      `- **${i.severity} · ${i.code}** · ${i.start.toFixed(3)}–${i.end.toFixed(3)} с ${markdown(i.id ?? '')} — ${markdown(i.description)} ${markdown(i.fix)}`,
    );
  if (config.decorations.length)
    lines.push(
      '',
      'Фоновые элементы вне эвристики перекрытий и движения: ' +
        report.config.decorations.map(markdown).join(', '),
    );
  if (config.allow.length)
    lines.push(
      '',
      '## Разрешённые интервалы',
      '',
      ...report.config.allow.map((a) => `- ${a.type} · ${a.start}–${a.end} с — ${markdown(a.reason)}`),
    );
  lines.push('', '## Требуют Chromium, не проверялись', '', ...report.chromium.map((v) => '- ' + v));
  for (const sheet of report.sheets)
    lines.push(
      '',
      '![' + sheet.name + '](' + sheet.name + ')',
      '',
      ...sheet.frames.map((f) => '- Кадр ' + f.frame + ' — ' + f.labels.map(markdown).join(', ')),
    );
  const notice = () => 'Отчёт сокращён. Скрыто диагностик: ' + report.hiddenIssues;
  let md = lines.join('\n') + '\n';
  if (Buffer.byteLength(md) > reportBytes - 256) {
    report.truncated = true;
    md =
      Buffer.from(md)
        .subarray(0, reportBytes - 260)
        .toString()
        .split('\n')
        .slice(0, -1)
        .join('\n') + '\n';
  }
  let json = JSON.stringify(report, null, 2);
  if (Buffer.byteLength(json) >= reportBytes) {
    report.truncated = true;
    report.sheets = [];
    json = JSON.stringify(report, null, 2);
  }
  if (Buffer.byteLength(json) >= reportBytes) {
    report.config.allow = [];
    report.config.decorations = [];
    json = JSON.stringify(report, null, 2);
  }
  if (report.truncated) md += '\n' + notice() + '\n';
  writeFileSync(join(job.out, 'report.json'), json + '\n');
  writeFileSync(join(job.out, 'report.md'), md);
  return report;
}
