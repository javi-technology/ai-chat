import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.spec.ts'],
    // Os testes de billing dividem o emulador (ex.: o fator vigente em
    // config/billing), então os arquivos rodam um de cada vez.
    fileParallelism: false,
  },
});
