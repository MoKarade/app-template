import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.{ts,tsx}'],
    coverage: {
      provider: 'v8',
      include: [
        'src/domain/**/*.ts',
        'src/services/**/*.ts',
        'src/store/**/*.ts',
        'src/components/**/*.tsx',
        'cloudrun/proxy/*.mjs',
        'scripts/*.mjs',
      ],
      exclude: ['**/*.d.ts', 'cloudrun/proxy/dist/**', 'cloudrun/proxy/mcp-core/**'],
      reporter: ['text', 'text-summary', 'json-summary'],
      reportsDirectory: 'coverage',
      thresholds: {
        lines: 90,
        functions: 90,
        statements: 90,
      },
    },
  },
});
