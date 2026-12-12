import { defineConfig } from '@rsbuild/core'
import {
  resolveAlias,
  sharedCssModules,
  sharedPlugins,
  sharedRspack,
  sharedSourceDefine,
  sharedTsconfigPath,
} from './rsbuild.shared'

export default defineConfig({
  plugins: sharedPlugins(),
  source: {
    tsconfigPath: sharedTsconfigPath,
    entry: {
      'fika-embed': {
        // Supply a base so Rspack never emits a directory import for host
        // bundlers. Initialize the document-relative base before the library.
        baseUri: '/',
        import: ['./src/embed/runtime.ts', './src/embed/index.ts'],
      },
    },
    define: sharedSourceDefine,
  },
  resolve: {
    alias: resolveAlias,
  },
  server: {
    // `scripts/copy-embed-public.mjs` explicitly copies `mocks`, `imgs`, `fonts`;
    // prevent Rsbuild from copying untracked local `_e2e*`/`_bench*` fixtures.
    publicDir: {
      copyOnBuild: false,
    },
  },
  output: {
    target: 'web',
    module: true,
    // Relative URLs so a host can serve this directory from any prefix
    // (`/fika-assets/fika-embed.css` → `./fonts/…`).
    assetPrefix: './',
    distPath: {
      root: 'dist/embed',
      js: '',
      css: '',
      jsAsync: 'chunks',
      cssAsync: 'chunks',
      font: 'fonts',
    },
    autoExternal: {
      dependencies: false,
      optionalDependencies: false,
      peerDependencies: true,
    },
    filenameHash: false,
    filename: {
      js: '[name].js',
      css: '[name].css',
      font: '[name][ext]',
    },
    dataUriLimit: 0,
    sourceMap: false,
    cleanDistPath: true,
    cssModules: sharedCssModules,
    legalComments: 'none',
  },
  tools: {
    htmlPlugin: false,
    // The host loads all styles from fika-embed.css. An editor chunk must
    // never depend on an extra stylesheet after its CSS has been merged.
    cssExtract: { pluginOptions: { runtime: false } },
    rspack(config) {
      const shared = sharedRspack()
      config.module ??= {}
      config.module.parser = {
        ...config.module.parser,
        ...shared.module.parser,
      }
      config.node = {
        ...(typeof config.node === 'object' ? config.node : {}),
        ...shared.node,
      }
      config.output ??= {}
      config.output.library = { type: 'module' }
      // Hosts import the stable entry but cache its lazy assets independently.
      // Never reuse an earlier release's URL for a different editor chunk.
      config.output.chunkFilename = 'chunks/[name].[contenthash:10].js'
    },
  },
})
