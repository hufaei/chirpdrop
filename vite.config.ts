import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  base: './',
  plugins: [react()],
  optimizeDeps: {
    include: ['ggwave'],
  },
  test: {
    environment: 'node',
    server: {
      deps: {
        inline: ['ggwave'],
      },
    },
  },
});
