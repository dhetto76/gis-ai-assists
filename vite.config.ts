import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api': 'http://localhost:4310' } },
  // The self-update tests drive real Git repositories, which takes well over vitest's 5 s default on Windows.
  test: { testTimeout: 60_000 },
} as Parameters<typeof defineConfig>[0]);
