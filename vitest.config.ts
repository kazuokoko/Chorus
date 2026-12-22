import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      // Must come before the general '@' alias to avoid @/ matching first
      { find: '@/generated/prisma/client', replacement: path.resolve(__dirname, './src/__mocks__/prisma-client.ts') },
      { find: '@', replacement: path.resolve(__dirname, './src') },
    ],
  },
  test: {
    reporters: process.env.GITHUB_ACTIONS === 'true' ? ['default', 'github-actions'] : ['default'],
    globals: true,
    environment: 'node',
    setupFiles: ['./vitest.setup.ts'],
    // Raise the default 5000ms timeout: the full suite (~13.9k tests across
    // 642 files) is CPU-bound under parallel workers; on loaded machines
    // (load avg > 6) tests intermittently hit the 5s default and fail with
    // "Test timed out in 5000ms" even though they pass solo. 15s gives ample
    // headroom without masking genuine hangs (real hangs still fail, just later).
    testTimeout: 15000,
    hookTimeout: 15000,
    include: ['src/**/__tests__/**/*.test.{ts,tsx}', 'cli/**/__tests__/**/*.test.mjs'],
    exclude: ['node_modules', '.next', 'packages'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'lcov', 'json', 'json-summary'],
      include: ['src/services/**/*.ts', 'src/lib/**/*.ts'],
      exclude: [
        'src/**/__tests__/**',
        'src/**/__mocks__/**',
        'src/**/__test-utils__/**',
        'src/lib/prisma.ts',
        'src/lib/redis.ts',
        'src/lib/empty.ts',
        'src/lib/export/export-pdf.ts',
        'src/lib/export/export-docx.ts',
        'src/lib/export/remark-mermaid.ts',
      ],
      thresholds: {
        lines: 95,
        statements: 95,
        branches: 85,
        functions: 93,
      },
    },
  },
});
