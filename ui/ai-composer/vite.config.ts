import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    outDir: '../../public',
    emptyOutDir: false,
    lib: { entry: 'src/index.ts', name: 'AriadneAIComposer', formats: ['iife'], fileName: () => 'ai-composer.js' },
    sourcemap: false,
    minify: true,
  },
});
