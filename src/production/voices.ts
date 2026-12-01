import { stableHash } from '../core/cache.js';

/**
 * Постоянные голоса персонажей (CF-03.3).
 *
 * Синтез — Yandex SpeechKit. Из каталога SpeechKit проверено только сочетание livetts / vasily / sales (пилот CF-01.4),
 * поэтому все реплики синтезируются им, а различимость второстепенных персонажей обеспечивает постоянная обработка
 * голоса (высота тона с сохранением формант, тембр, «цифровой» эффект для робота). Это не стоит денег и не требует
 * непроверенных голосов. После проверки других голосов в платном пилоте их можно назначить в `tts` профиля —
 * ключ кеша включает голос, поэтому смена голоса не испортит кеш.
 *
 * Геннадий — без обработки: Василий, LiveTTS, амплуа sales.
 */

export interface VoiceProfile {
  /** Параметры SpeechKit (только сочетания из TTS_CATALOG). */
  tts: { voice: string; role: string };
  /** Постоянная обработка голоса после синтеза. */
  dsp: {
    /** Сдвиг высоты тона, полутоны (формантный сдвиг сохраняет естественность). */
    pitchSemitones: number;
    /** Тембр: срез низов / верхов, Гц (0 — без среза). */
    highpassHz: number;
    lowpassHz: number;
    /** Небольшой «цифровой» оттенок (робот). */
    robot: boolean;
    /** Громкость относительно Геннадия, дБ. */
    gainDb: number;
  };
  label: string;
}

const VASILY = { voice: 'vasily', role: 'sales' };

export const VOICE_PROFILES: Readonly<Record<string, VoiceProfile>> = {
  gennady: { tts: VASILY, dsp: { pitchSemitones: 0, highpassHz: 0, lowpassHz: 0, robot: false, gainDb: 0 }, label: 'Василий (LiveTTS, sales), без обработки' },
  boss: { tts: VASILY, dsp: { pitchSemitones: -3, highpassHz: 0, lowpassHz: 7000, robot: false, gainDb: 1 }, label: 'Василий −3 полутона, плотнее и ниже' },
  employee: { tts: VASILY, dsp: { pitchSemitones: 2.5, highpassHz: 160, lowpassHz: 0, robot: false, gainDb: -1 }, label: 'Василий +2,5 полутона, легче' },
  sales: { tts: VASILY, dsp: { pitchSemitones: 1.5, highpassHz: 120, lowpassHz: 0, robot: false, gainDb: 0 }, label: 'Василий +1,5 полутона, ярче' },
  client: { tts: VASILY, dsp: { pitchSemitones: -1.5, highpassHz: 0, lowpassHz: 5500, robot: false, gainDb: 0 }, label: 'Василий −1,5 полутона, мягче' },
  ai: { tts: VASILY, dsp: { pitchSemitones: 1, highpassHz: 300, lowpassHz: 6000, robot: true, gainDb: -1 }, label: 'Василий +1 полутон, цифровой оттенок' },
};

export function profileFor(character: string): VoiceProfile {
  return VOICE_PROFILES[character] ?? VOICE_PROFILES.gennady!;
}

/** Ключ кеша обработанной реплики: текст + голос + параметры синтеза + обработка. */
export function voicedLineKey(text: string, p: VoiceProfile, ttsKey: string): string {
  return stableHash({ v: 1, text: text.trim(), tts: p.tts, ttsKey, dsp: p.dsp });
}

/** Цепочка фильтров FFmpeg для профиля. hasRubberband — есть ли фильтр rubberband (иначе asetrate). */
export function dspFilter(p: VoiceProfile, hasRubberband: boolean, rate = 48000): string {
  const f: string[] = [`aresample=${rate}`, 'aformat=channel_layouts=mono'];
  const ratio = Math.pow(2, p.dsp.pitchSemitones / 12);
  if (Math.abs(p.dsp.pitchSemitones) > 1e-6) {
    if (hasRubberband) f.push(`rubberband=pitch=${ratio.toFixed(5)}:formant=preserved`);
    else f.push(`asetrate=${Math.round(rate * ratio)}`, `aresample=${rate}`, `atempo=${(1 / ratio).toFixed(5)}`);
  }
  if (p.dsp.highpassHz) f.push(`highpass=f=${p.dsp.highpassHz}`);
  if (p.dsp.lowpassHz) f.push(`lowpass=f=${p.dsp.lowpassHz}`);
  if (p.dsp.robot) f.push('flanger=delay=2:depth=1.5:regen=20:speed=0.6', 'aecho=0.8:0.6:12:0.25');
  if (p.dsp.gainDb) f.push(`volume=${p.dsp.gainDb}dB`);
  return f.join(',');
}
