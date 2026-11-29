import { defineConfig } from 'vitest/config';

// No GitHub Pages o site fica em /<repo>/; localmente e no Kubernetes, em /.
const base = process.env.BASE_PATH ?? '/';

export default defineConfig({
  base,
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    // acesso de outros containers (ex.: testes de navegador com Playwright)
    allowedHosts: ['dev', 'host.docker.internal'],
    // montagens do Windows dentro do Docker não propagam eventos de arquivo
    watch: process.env.CHOKIDAR_USEPOLLING === 'true' ? { usePolling: true, interval: 200 } : {},
  },
  test: {
    include: ['tests/**/*.test.ts'],
    passWithNoTests: true,
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['src/engine/**'],
      reporter: ['text', 'html'],
    },
  },
});
