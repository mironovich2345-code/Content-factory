import { describe, expect, it } from 'vitest';
import { maskSecret, redact, registerSecret } from '../src/core/redact.js';
import { FAKE } from './helpers.js';

describe('маскирование секретов', () => {
  it('скрывает известные форматы ключей', () => {
    const s = `tg ${FAKE.telegram} oa ${FAKE.openai} url https://x/?access_token=abc123&x=1 Bearer abcdefghijkl`;
    const r = redact(s);
    expect(r).not.toContain(FAKE.telegram);
    expect(r).not.toContain(FAKE.openai);
    expect(r).not.toContain('abc123');
    expect(r).not.toContain('abcdefghijkl');
  });

  it('скрывает зарегистрированные значения произвольного формата', () => {
    registerSecret('my-very-custom-secret-value');
    expect(redact('error: my-very-custom-secret-value failed')).toBe('error: [REDACTED] failed');
  });

  it('maskSecret не раскрывает значение', () => {
    expect(maskSecret(undefined)).toBe('не задан');
    const m = maskSecret(FAKE.openai);
    expect(m).not.toContain(FAKE.openai.slice(0, 10));
  });
});
