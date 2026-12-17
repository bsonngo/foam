const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const production = process.argv.includes('--production');

function copyKatexAssets() {
  let katexCssPath;
  try {
    katexCssPath = require.resolve('katex/dist/katex.min.css');
  } catch {
    throw new Error(
      'KaTeX CSS asset is missing: could not resolve katex/dist/katex.min.css.'
    );
  }
  const katexFontsDir = path.join(path.dirname(katexCssPath), 'fonts');
  if (!fs.existsSync(katexFontsDir)) {
    throw new Error(`KaTeX fonts directory is missing: ${katexFontsDir}`);
  }
  const woff2Fonts = fs
    .readdirSync(katexFontsDir)
    .filter(file => file.endsWith('.woff2'))
    .sort();
  if (woff2Fonts.length === 0) {
    throw new Error(`No .woff2 font files found in ${katexFontsDir}`);
  }

  const outKatexDir = path.join(__dirname, 'out', 'live-editor', 'katex');
  const outFontsDir = path.join(outKatexDir, 'fonts');
  fs.mkdirSync(outFontsDir, { recursive: true });
  fs.copyFileSync(katexCssPath, path.join(outKatexDir, 'katex.min.css'));
  for (const fontFile of woff2Fonts) {
    fs.copyFileSync(
      path.join(katexFontsDir, fontFile),
      path.join(outFontsDir, fontFile)
    );
  }
}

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
  .then(() => {
    copyKatexAssets();
  })
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
