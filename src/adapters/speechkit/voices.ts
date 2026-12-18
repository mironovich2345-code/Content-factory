/**
 * Каталог допустимых сочетаний модели, голоса и амплуа SpeechKit API v3.
 *
 * Только явно перечисленные сочетания разрешены к отправке: несовместимый запрос отклоняется
 * ДО резерва бюджета и до обращения к API. Подстановки другой модели/голоса (fallback) нет.
 * Источник: https://aistudio.yandex.ru/ru/docs/speechkit/tts/voices (голос vasily, амплуа sales — модель livetts;
 * сверено владельцем по результатам пилота). Расширение каталога — только осознанным изменением кода.
 */

export interface ModelSpec {
  /** Поддерживает ли модель подсказку скорости (speed). LiveTTS — нет. */
  supportsSpeed: boolean;
  voices: Record<string, readonly string[]>;
}

export const TTS_CATALOG: Readonly<Record<string, ModelSpec>> = {
  livetts: { supportsSpeed: false, voices: { vasily: ['sales'] } },
};

export interface VoiceConfig {
  model: string;
  voice: string;
  role?: string;
  speed: number;
}

/** Причина отказа или undefined, если сочетание допустимо. */
export function voiceConfigProblem(c: VoiceConfig): string | undefined {
  const spec = TTS_CATALOG[c.model];
  if (!spec) return `модель «${c.model}» не входит в разрешённые (${Object.keys(TTS_CATALOG).join(', ')})`;
  const roles = spec.voices[c.voice];
  if (!roles) return `голос «${c.voice}» не поддерживается моделью ${c.model} (доступно: ${Object.keys(spec.voices).join(', ')})`;
  if (c.role && !roles.includes(c.role)) return `амплуа «${c.role}» недоступно для ${c.model}/${c.voice} (доступно: ${roles.join(', ')})`;
  if (!spec.supportsSpeed && Math.abs(c.speed - 1) > 1e-9) {
    return `модель ${c.model} не поддерживает изменение скорости речи: YANDEX_TTS_SPEED должен быть 1 (сейчас ${c.speed})`;
  }
  return undefined;
}
