import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.{ts,tsx}'],
    environment: 'node',
    // Тесты никогда не должны видеть реальный .env владельца.
    env: { CF_DISABLE_DOTENV: '1' },
    testTimeout: 15000,
  },
});
