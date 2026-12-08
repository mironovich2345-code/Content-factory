import type { FileUpload, TgMessage, TgTransport, TgUpdate } from './telegram.js';

/**
 * Mock Telegram для тестов, бесплатного сквозного прогона и сборки скриншотов экранов.
 * Ничего не отправляет в сеть: записывает все вызовы и выдаёт последовательные message_id.
 */
export interface RecordedCall {
  method: string;
  params: Record<string, unknown>;
  file?: string;
  messageId?: number;
}

export class MockTelegram implements TgTransport {
  readonly calls: RecordedCall[] = [];
  webhookUrl = '';
  /** CF-07: содержимое «присланных» файлов по file_id. */
  readonly files = new Map<string, Buffer>();
  private nextId = 100;
  private queue: TgUpdate[][] = [];

  async call<T>(method: string, params: Record<string, unknown>): Promise<T> {
    if (method === 'getWebhookInfo') return { url: this.webhookUrl, pending_update_count: 0 } as T;
    if (method === 'getUpdates') {
      const batch = this.queue.shift();
      if (batch) return batch as T;
      // как настоящий long polling: пустой ответ приходит не мгновенно
      await new Promise((r) => setTimeout(r, 20));
      return [] as T;
    }
    const rec: RecordedCall = { method, params };
    if (method === 'sendMessage') {
      rec.messageId = this.nextId++;
      this.calls.push(rec);
      return { message_id: rec.messageId, chat: { id: Number(params.chat_id), type: 'private' }, date: Math.floor(Date.now() / 1000), text: String(params.text) } as T;
    }
    this.calls.push(rec);
    return true as T;
  }

  async upload(req: FileUpload): Promise<TgMessage> {
    const id = this.nextId++;
    this.calls.push({ method: req.method, params: req.params, file: req.file, messageId: id });
    const fileId = `mock-file-${id}`;
    return {
      message_id: id,
      chat: { id: Number(req.params.chat_id), type: 'private' },
      date: Math.floor(Date.now() / 1000),
      ...(req.field === 'video' ? { video: { file_id: fileId } } : { document: { file_id: fileId } }),
    };
  }

  async download(fileId: string, maxBytes: number): Promise<Buffer> {
    const b = this.files.get(fileId);
    if (!b) throw new Error('файл не найден');
    if (b.length > maxBytes) throw new Error('файл слишком большой');
    return b;
  }

  pushUpdates(batch: TgUpdate[]): void {
    this.queue.push(batch);
  }

  /** Исходящие сообщения/файлы (без служебных вызовов). */
  outgoing(): RecordedCall[] {
    return this.calls.filter((c) => ['sendMessage', 'sendVideo', 'sendDocument', 'editMessageText'].includes(c.method));
  }

  clear(): void {
    this.calls.length = 0;
  }
}

/** Конструкторы входящих обновлений. */
export class UpdateFactory {
  private uid = 1;
  private mid = 1;
  constructor(
    readonly ownerId: number,
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
  ) {}

  text(text: string, from = this.ownerId, chatType = 'private', date = this.now()): TgUpdate {
    return { update_id: this.uid++, message: { message_id: this.mid++, from: { id: from }, chat: { id: chatType === 'private' ? from : -100500, type: chatType }, text, date } };
  }

  /** Присланный владельцем файл (CF-07). Содержимое кладётся в mock.files. */
  file(mock: { files: Map<string, Buffer> }, name: string, content: string | Buffer, from = this.ownerId, date = this.now()): TgUpdate {
    const id = `up-${this.uid}-${this.mid}`;
    mock.files.set(id, Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'));
    return { update_id: this.uid++, message: { message_id: this.mid++, from: { id: from }, chat: { id: from, type: 'private' }, document: { file_id: id, file_name: name, file_size: mock.files.get(id)!.length }, date } };
  }

  click(data: string, messageId: number, from = this.ownerId): TgUpdate {
    return {
      update_id: this.uid++,
      callback_query: { id: `cb${this.uid}`, from: { id: from }, data, message: { message_id: messageId, chat: { id: from, type: 'private' }, date: this.now() } },
    };
  }
}
