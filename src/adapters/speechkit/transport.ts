/** Транспорт синтеза: позволяет подменять реальный SDK mock-реализацией в тестах. */

export interface SynthesisParams {
  text: string;
  model: string;
  voice: string;
  role?: string;
  speed: number;
  outPath: string;
  timeoutMs: number;
}

export interface SynthesisOutcome {
  bytes: number;
  lengthMs?: number | null;
}

export interface SpeechKitTransport {
  readonly name: string;
  selftest(): Promise<{ ok: boolean; sdkVersion?: string; python?: string; error?: string }>;
  synthesize(params: SynthesisParams): Promise<SynthesisOutcome>;
  /** Собрать запрос средствами SDK без отправки (бесплатно). Необязательно для mock-транспортов. */
  buildRequest?(params: Omit<SynthesisParams, 'outPath' | 'timeoutMs'>): Promise<Record<string, unknown>>;
}
