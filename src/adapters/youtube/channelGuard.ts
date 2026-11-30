import { ChannelMismatchError } from '../../core/errors.js';

const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{22}$/;

export function isValidChannelId(id: string | undefined): boolean {
  return !!id && CHANNEL_ID_RE.test(id);
}

/**
 * Единственная точка проверки канала. Строгое сравнение без нормализации:
 * любое расхождение (включая регистр) запрещает операции записи.
 */
export function assertChannelMatch(expected: string, actual: string | undefined): void {
  if (!isValidChannelId(expected)) throw new ChannelMismatchError(expected, actual);
  if (!actual || actual !== expected) throw new ChannelMismatchError(expected, actual);
}
