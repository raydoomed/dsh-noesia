import { defineConfig } from 'tsdown'

const ID = '@noesia/companion'
const js = (): { js: string } => ({ js: '.js' })

export default defineConfig([
  {
    entry: ['src/index.ts'],
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    dts: false,
    clean: true,
    outExtensions: js,
    deps: { neverBundle: [/^@deepseek-ai\//, /^node:/] },
  },
  {
    entry: { client: 'src/client/index.tsx' },
    outDir: 'lib',
    format: ['cjs'],
    inputOptions: { platform: 'browser' },
    target: 'es2024',
    dts: false,
    clean: false,
    minify: false,
    outExtensions: js,
    deps: { neverBundle: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'] },
    banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(ID)}, factory: (require) => {`,
    footer: 'return module.exports; } });',
    outputOptions: {
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
  },
])
