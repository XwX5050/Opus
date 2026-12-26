import { defineConfig } from 'vite';
import { defaultExclude } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Keep the renderer stable across changes to the on-demand switcher and
  // sidebar chunks. Otherwise their shared React imports pull it into index.
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: "react-dom", test: /[\\/]node_modules[\\/]react-dom[\\/]/ }],
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './vitest.setup.ts',
    restoreMocks: true,
    // Playwright specs live in tests/e2e and run via `npm run test:e2e`.
    // .worktrees and .tower/worktrees hold development worktrees whose sources
    // must not be tested here.
    exclude: [...defaultExclude, 'tests/e2e/**', '.worktrees/**', '.tower/**'],
  },
});
