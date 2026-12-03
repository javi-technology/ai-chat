import { defineConfig } from 'tsup';

// O deploy das Functions só envia a pasta functions/ e não resolve pacotes
// locais do workspace, então o @ai-chat/shared é embutido no bundle.
// As dependências declaradas em functions/package.json ficam externas.
export default defineConfig({
  entry: ['src/index.ts'],
  outDir: 'lib',
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  clean: true,
  sourcemap: true,
  noExternal: ['@ai-chat/shared'],
});
