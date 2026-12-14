const esbuild = require('esbuild');

const production = process.argv.includes('--production');

esbuild
  .build({
    absWorkingDir: __dirname,
    entryPoints: {
      main: 'src/vscode/features/live-editor/webview/main.ts',
      styles: 'src/vscode/features/live-editor/webview/styles.css',
    },
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    outdir: 'out/live-editor',
    entryNames: '[name]',
    assetNames: 'assets/[name]-[hash]',
    loader: {
      '.woff': 'file',
      '.woff2': 'file',
      '.ttf': 'file',
      '.svg': 'file',
      '.png': 'file',
    },
    minify: production,
    sourcemap: production ? false : 'inline',
  })
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
