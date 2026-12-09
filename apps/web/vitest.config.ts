import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Component modules (.tsx) use the automatic JSX runtime, like Next.js.
  oxc: { jsx: { runtime: 'automatic' } },
  test: {
    include: ['**/*.test.ts'],
    exclude: ['node_modules/**', '.next/**', 'e2e/**'],
    passWithNoTests: true,
  },
});
