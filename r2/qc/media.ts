import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { issue, type Finding, type Settings } from './config.js';

type Kind = 'black' | 'blank' | 'freeze' | 'silence' | 'clipping';
const labels: Record<Kind, [string, string]> = {
  black: ['Чёрный экран', 'Проверьте фон, дорожки и границы перехода.'],
  blank: ['Однотонный кадр', 'Проверьте видимость элементов и загрузку изображений.'],
  freeze: ['Кадр не меняется', 'Проверьте тайминг анимации или укажите интервал статики.'],
  silence: ['Тишина в аудиодорожке', 'Проверьте исходный звук и уровень микса.'],
  clipping: ['Устойчивые пики около предела амплитуды', 'Уменьшите усиление перед кодированием.'],
};
// Subtract every approved interval; a partially approved defect still has a tail.
export function spans(c: Settings, kind: Kind, start: number, end: number) {
  let ranges = [[start, end] as const];
  for (const a of c.allow.filter((v) => v.type === kind)) {
    ranges = ranges.flatMap(([s, e]) =>
      [[s, Math.min(e, a.start)] as const, [Math.max(s, a.end), e] as const].filter(([x, y]) => x < y),
    );
  }
  const [warn, fail] = c[kind];
  return ranges
    .filter(([s, e]) => e > s && e - s + 1e-8 >= warn)
    .map(([s, e]) =>
      issue(kind.toUpperCase(), ...labels[kind], s, e, e - s + 1e-8 >= fail ? 'FAIL' : 'WARNING'),
    );
}
export function run(program: 'ffprobe' | 'ffmpeg', args: string[], input?: Buffer) {
  const result = spawnSync(program, ['-v', 'error', ...args], {
    timeout: 180000,
    maxBuffer: 128 * 1024 * 1024,
    input,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 || result.stderr.length)
    throw Error(result.stderr.toString().slice(0, 240) || 'FFmpeg exited ' + result.status);
  return result.stdout;
}
type Stream = {
  sample_aspect_ratio?: string;
  tags?: { rotate?: string };
  side_data_list?: { side_data_type: string; rotation?: number; displaymatrix?: string }[];
  channels?: number;
  codec_type: string;
  codec_name: string;
  width: number;
  height: number;
  duration?: string;
  avg_frame_rate: string;
  nb_frames?: string;
  start_time?: string;
  disposition?: { attached_pic?: number };
};
type Metrics = {
  container?: string;
  codec?: string;
  width?: number;
  height?: number;
  fps?: number;
  duration?: number;
  frames?: number;
  audio?: boolean;
  peak?: number;
  audioDuration?: number;
};
// A narrow moving edge can be diluted by the frame-wide average. Require a
// coherent 2x2 change of the same polarity, still present on the next frame.
// Single-pixel noise and one-frame flashes alone cannot split a freeze.
function localChange(anchor: Buffer, data: Buffer, offset: number, width: number) {
  const stride = anchor.length;
  if (offset + 2 * stride > data.length) return false;
  function changed(j: number, sign: number) {
    const value = anchor[j]!;
    return sign * (data[offset + j]! - value) >= 24 && sign * (data[offset + stride + j]! - value) >= 24;
  }
  for (let j = 0; j < stride - width - 1; j++) {
    const delta = data[offset + j]! - anchor[j]!;
    if (Math.abs(delta) < 24 || j % width === width - 1) continue;
    const sign = Math.sign(delta);
    if (changed(j, sign) && changed(j + 1, sign) && changed(j + width, sign) && changed(j + width + 1, sign))
      return true;
  }
  return false;
}

function deviation(plane: Buffer) {
  let sum = 0,
    square = 0;
  for (const x of plane) {
    sum += x;
    square += x * x;
  }
  return Math.sqrt(Math.max(0, square / plane.length - (sum / plane.length) ** 2));
}
function visual(data: Buffer, fps: number, c: Settings, issues: Finding[], loadChroma: () => Buffer) {
  let chroma: Buffer | undefined;
  let colorAnchor: Buffer | undefined;
  const plane = 48 * 80;
  const stride = 96 * 160,
    count = data.length / stride;
  let active: Kind | undefined,
    start = 0;
  function change(next: Kind | undefined, index: number) {
    if (next === active) return;
    if (active) issues.push(...spans(c, active, start / fps, index / fps));
    active = next;
    start = index;
  }
  let anchor: Buffer | undefined;
  for (let i = 0; i < count; i++) {
    const frame = data.subarray(i * stride, (i + 1) * stride);
    let sum = 0,
      square = 0,
      diff = 0;
    for (let j = 0; j < stride; j++) {
      const y = frame[j]!;
      sum += y;
      square += y * y;
      if (anchor) diff += Math.abs(y - anchor[j]!);
    }
    const mean = sum / stride,
      sd = Math.sqrt(Math.max(0, square / stride - mean * mean));
    const uniform = sd <= c.uniformStd;
    if (uniform) {
      // Keep the original gray measurement. Only ambiguous blank frames need U/V.
      if (mean > c.blackLevel) {
        chroma ??= loadChroma();
        if (chroma.length !== count * 2 * plane) throw Error('Chroma frame count mismatch');
        const color = chroma.subarray(i * 2 * plane, (i + 1) * 2 * plane);
        if (
          deviation(color.subarray(0, plane)) > c.uniformStd ||
          deviation(color.subarray(plane)) > c.uniformStd
        ) {
          let delta = 0;
          if (colorAnchor)
            for (let j = 0; j < color.length; j++) delta += Math.abs(color[j]! - colorAnchor[j]!);
          if (colorAnchor && delta / color.length <= c.stillDelta && diff / stride <= c.stillDelta) {
            change('freeze', i - 1);
            continue;
          }
          colorAnchor = color;
          anchor = frame;
          change(undefined, i);
          continue;
        }
      }
      change(mean <= c.blackLevel ? 'black' : 'blank', i);
      colorAnchor = anchor = undefined;
      continue;
    }
    colorAnchor = undefined;
    if (anchor && diff / stride <= c.stillDelta && !localChange(anchor, data, i * stride, 96)) {
      change('freeze', i - 1);
      continue;
    }
    change(undefined, i);
    anchor = frame;
  }
  change(undefined, count);
  return count;
}
function audio(data: Buffer, c: Settings, issues: Finding[], offset: number, channels: number) {
  // Per-channel floating-point PCM, 50 ms per window. Avoid downmix cancellation.
  const rate = 48000,
    samples = data.length / (4 * channels),
    block = rate / 20;
  let peak = 0,
    dc = false;
  const starts = new Map<Kind, number>();
  function flag(kind: Kind, active: boolean, i: number) {
    const s = starts.get(kind);
    if (active && s === undefined) starts.set(kind, i);
    if (!active && s !== undefined) {
      issues.push(...spans(c, kind, offset + s / rate, offset + i / rate));
      starts.delete(kind);
    }
  }
  for (let i = 0; i < samples; i += block) {
    const end = Math.min(samples, i + block),
      n = end - i;
    let rms = 0,
      clipped = 0;
    for (let ch = 0; ch < channels; ch++) {
      let sum = 0,
        sq = 0,
        hits = 0;
      for (let j = i; j < end; j++) {
        const v = data.readFloatLE((j * channels + ch) * 4),
          amp = Math.abs(v);
        peak = Math.max(peak, amp);
        sum += v;
        sq += v * v;
        if (amp >= c.clipLevel) hits++;
      }
      rms = Math.max(rms, Math.sqrt(sq / n));
      clipped = Math.max(clipped, hits / n);
      if (!dc && n === block && Math.abs(sum / n) > c.dcOffset) {
        dc = true;
        issues.push(
          issue(
            'AUDIO_DC',
            'Возможное смещение сигнала',
            'Проверьте постоянную составляющую аудио.',
            offset + i / rate,
            offset + end / rate,
            'WARNING',
          ),
        );
      }
    }
    flag('silence', rms < 10 ** (c.silentDb / 20), i);
    flag('clipping', clipped >= c.clipRatio, i);
  }
  flag('silence', false, samples);
  flag('clipping', false, samples);
  return { peak, audioDuration: samples / rate };
}
export function inspectMedia(path: string, c: Settings) {
  const issues: Finding[] = [],
    metrics: Metrics = {};
  const file = resolve(path),
    input = ['-protocol_whitelist', 'file', '-i', file];
  let probe: {
    streams: Stream[];
    format: { format_name: string; duration?: string; tags?: { major_brand?: string } };
  };
  try {
    probe = JSON.parse(run('ffprobe', [...input, '-show_streams', '-show_format', '-of', 'json']).toString());
  } catch (e) {
    issues.push(issue('PROBE', 'Файл не читается: ' + String(e), 'Проверьте путь и целостность контейнера.'));
    return { issues, metrics };
  }
  // Match the 0:V:0 selector used for both decoding and contact sheets.
  const videos = probe.streams.filter((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (videos.length > 1) {
    issues.push(
      issue(
        'VIDEO_MULTIPLE',
        'Несколько видеопотоков: ' + videos.length,
        'Оставьте один основной поток без альтернативных дорожек.',
      ),
    );
    return { issues, metrics };
  }
  const v = videos[0];
  const a = probe.streams.find((s) => s.codec_type === 'audio');
  metrics.audio = !!a;
  metrics.container = probe.format.tags?.major_brand ?? probe.format.format_name;
  if (
    !probe.format.format_name.split(',').includes('mp4') ||
    !/^(iso|mp4|avc|M4V|dash|MSNV|cmf)/i.test(metrics.container)
  )
    issues.push(issue('CONTAINER', 'Ожидался MP4, получен ' + metrics.container, 'Перепакуйте файл в MP4.'));
  if (!a && c.requireAudio)
    issues.push(
      issue('AUDIO_MISSING', 'Нет обязательной аудиодорожки', 'Добавьте звук при мультиплексировании.'),
    );
  if (!v) {
    issues.push(issue('VIDEO_EMPTY', 'Нет видеопотока', 'Проверьте экспорт видеодорожки.'));
    return { issues, metrics };
  }
  const [n, d] = v.avg_frame_rate.split('/').map(Number),
    fps = d ? n! / d : 0;
  const duration = Number(v.duration ?? probe.format.duration ?? 0);
  Object.assign(metrics, { width: v.width, height: v.height, codec: v.codec_name, fps, duration });
  if (v.codec_name !== c.codec)
    issues.push(
      issue('CODEC', `Кодек ${v.codec_name}, ожидался ${c.codec}`, 'Повторите кодирование с нужным кодеком.'),
    );
  // This profile requires square pixels and an untransformed display.
  // Autorotation and the thumbnail scale below would otherwise mask a mismatch.
  const matrix = v.side_data_list?.find((d) => d.side_data_type === 'Display Matrix');
  const rotation = Number(matrix?.rotation ?? v.tags?.rotate ?? 0);
  const sar = v.sample_aspect_ratio ?? '1:1';
  const [num, den] = sar.split(':').map(Number);
  const square = sar === 'N/A' || sar === '0:1' || (num === den && Number(num) > 0);
  const identity = [65536, 0, 0, 0, 65536, 0, 0, 0, 1073741824];
  const values = matrix?.displaymatrix
    ?.trim()
    .split('\n')
    .flatMap((row) =>
      row
        .slice(row.indexOf(':') + 1)
        .trim()
        .split(/\s+/)
        .map(Number),
    );
  const transformed = matrix && (!values || values.length !== 9 || identity.some((v, i) => v !== values[i]));
  if (v.width !== c.width || v.height !== c.height || !square || rotation % 360 !== 0 || transformed)
    issues.push(
      issue(
        'RESOLUTION',
        `Размер ${v.width}×${v.height}, SAR ${sar}, поворот ${rotation}°. Ожидался ${c.width}×${c.height} без преобразований`,
        'Проверьте размер композиции и экспорт.',
      ),
    );
  if (Math.abs(fps - c.fps) > c.fpsTolerance)
    issues.push(issue('FPS', `Частота ${fps}, ожидалось ${c.fps}`, 'Проверьте FPS композиции.'));
  const expected = c.duration ?? duration;
  const tolerance = (c.frameTolerance + 0.001) / c.fps;
  if (!duration || Math.abs(duration - expected) > tolerance)
    issues.push(
      issue(
        'DURATION',
        `Длительность ${duration} с вместо ${expected} с`,
        'Сверьте монтаж с длительностью задания.',
        Math.min(duration, expected),
        Math.max(duration, expected),
      ),
    );
  try {
    const data = run('ffmpeg', [
      '-xerror',
      ...input,
      '-map',
      '0:V:0',
      '-vf',
      'scale=96:160:flags=area,format=gray',
      '-fps_mode',
      'passthrough',
      '-f',
      'rawvideo',
      'pipe:1',
    ]);
    const count = visual(data, fps || c.fps, c, issues, () =>
      run('ffmpeg', [
        '-xerror',
        ...input,
        '-map',
        '0:V:0',
        '-vf',
        'scale=48:80:flags=area,format=yuv444p,extractplanes=u+v[u][v];[u][v]vstack',
        '-fps_mode',
        'passthrough',
        '-f',
        'rawvideo',
        'pipe:1',
      ]),
    );
    metrics.frames = count;
    const wanted = Math.round(expected * c.fps);
    if (!count) issues.push(issue('VIDEO_EMPTY', 'Поток не содержит кадров', 'Повторите экспорт.'));
    if (Math.abs(count - wanted) > c.frameTolerance || (v.nb_frames && count !== Number(v.nb_frames)))
      issues.push(
        issue(
          'FRAME_COUNT',
          `Декодировано ${count}, ожидалось ${wanted}, в заголовке ${v.nb_frames ?? 'нет данных'}`,
          'Проверьте пропуски и частоту кадров.',
        ),
      );
    const actualEnd = Math.min(duration, count / (fps || c.fps));
    if (actualEnd + tolerance < expected || (v.nb_frames && count < Number(v.nb_frames)))
      issues.push(
        issue(
          'TRUNCATED',
          'Видео завершилось раньше ожидаемого',
          'Проверьте завершение рендера и загрузку файла.',
          actualEnd,
          Math.max(actualEnd, expected),
        ),
      );
  } catch (e) {
    issues.push(
      issue(
        'DECODE',
        'Ошибка декодирования видео: ' + String(e),
        'Проверьте целостность потока и повторите экспорт.',
        0,
        duration,
      ),
    );
  }
  if (a)
    try {
      const channels = a.channels ?? 2;
      const pcm = run('ffmpeg', [
        '-xerror',
        ...input,
        '-map',
        '0:a:0',
        '-ar',
        '48000',
        '-ac',
        String(channels),
        '-f',
        'f32le',
        'pipe:1',
      ]);
      const offset = Number(a.start_time ?? 0) - Number(v.start_time ?? 0);
      const stats = audio(pcm, c, issues, offset, channels);
      Object.assign(metrics, stats);
      if (!pcm.length)
        issues.push(issue('AUDIO_EMPTY', 'Пустая звуковая дорожка', 'Добавьте звуковые данные.'));
      if (Math.max(Math.abs(offset), Math.abs(stats.audioDuration + offset - duration)) > c.audioDrift)
        issues.push(
          issue(
            'AUDIO_SYNC',
            'Разные границы аудио и видео',
            'Проверьте начало и конец звука.',
            0,
            duration,
            'WARNING',
          ),
        );
    } catch (e) {
      issues.push(
        issue(
          'AUDIO_DECODE',
          'Ошибка декодирования звука: ' + String(e),
          'Перекодируйте звуковую дорожку.',
          0,
          duration,
        ),
      );
    }
  return { issues, metrics };
}
