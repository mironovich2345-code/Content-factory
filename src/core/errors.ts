/** Базовые типы ошибок фабрики. Сообщения не должны содержать секретов. */

export class CfError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** Не задан обязательный секрет/параметр. Это состояние «не настроено», а не сбой API. */
export class MissingConfigError extends CfError {
  constructor(readonly keys: string[]) {
    super(`Не заданы переменные окружения: ${keys.join(', ')}`, 'MISSING_CONFIG');
  }
}

/** Публикация/отправка заблокирована политикой. */
export class PublishingDisabledError extends CfError {
  constructor(reason: string) {
    super(`Публикация запрещена: ${reason}`, 'PUBLISHING_DISABLED');
  }
}

/** Платная операция заблокирована бюджетом или отсутствием разрешения. */
export class BudgetError extends CfError {
  constructor(reason: string) {
    super(`Платная операция заблокирована: ${reason}`, 'BUDGET_BLOCKED');
  }
}

/** Авторизованный YouTube-канал не совпадает с целевым. */
export class ChannelMismatchError extends CfError {
  constructor(
    readonly expected: string,
    readonly actual: string | undefined,
  ) {
    super(
      `Авторизован не тот YouTube-канал: ожидался ${expected}, получен ${actual ?? 'нет канала'}. Операции записи запрещены.`,
      'CHANNEL_MISMATCH',
    );
  }
}

/** Ошибка HTTP-вызова внешнего API (тело уже очищено от секретов). */
export class HttpError extends CfError {
  constructor(
    message: string,
    readonly status: number | undefined,
    readonly bodySnippet?: string,
  ) {
    super(message, status === undefined ? 'HTTP_NETWORK' : `HTTP_${status}`);
  }
}

export class OpenAiIncompleteError extends CfError {
  constructor(message: string, readonly costRub: number, readonly inputTokens?: number, readonly outputTokens?: number, readonly reasoningTokens?: number, readonly reason?: string, readonly maxOutputTokens?: number) {
    super(message, 'OPENAI_INCOMPLETE');
  }
}

export class TimeoutError extends CfError {
  constructor(what: string, ms: number) {
    super(`Превышен таймаут ${ms} мс: ${what}`, 'TIMEOUT');
  }
}
