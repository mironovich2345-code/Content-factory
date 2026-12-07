export interface FunnelEvent {
  /** `${источник}:${тип}:${ref}` — ключ дедупликации. */
  id: string;
  type: 'click' | 'lead' | 'payment';
  source: 'site' | 'chatplace' | 'payments';
  ref: string;
  at: string;
  projectId: string;
  platform: 'youtube' | 'instagram';
  rubric: string;
  amountRub?: number;
}

export interface FunnelState {
  events: Record<string, FunnelEvent>;
  sources: Partial<Record<'site' | 'chatplace' | 'payments', { connected: boolean; lastEventAt: string; received: number; duplicates: number }>>;
}
