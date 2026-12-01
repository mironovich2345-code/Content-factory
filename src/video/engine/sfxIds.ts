/** Идентификаторы звуковых эффектов (без зависимостей — используется и схемой эпизода, и звуковым монтажом). */
export const SFX_IDS = ['notification', 'phone_vibrate', 'alarm', 'keyboard', 'steps', 'door', 'sigh', 'whoosh', 'impact', 'pop'] as const;
export type SfxIdT = (typeof SFX_IDS)[number];
