// Build script for the extension host bundle and (later) the webview bundles.
// Usage: node esbuild.js [--watch] [--production]
const esbuild = require("esbuild");

const watch = process.argv.includes("--watch");
const production = process.argv.includes("--production");

/** @type {import('esbuild').BuildOptions} */
const baseOptions = {
  bundle: true,
  minify: production,
  sourcemap: !production,
  logLevel: "info",
};

// Extension host code: CommonJS for Node, with `vscode` kept external.
const extensionConfig = {
  ...baseOptions,
  entryPoints: ["src/extension.ts"],
  outfile: "dist/extension.js",
  platform: "node",
  format: "cjs",
  external: ["vscode"],
};

// Webview bundles (browser context). Each key becomes an output file name,
// e.g. `sidebar` -> media/webview/sidebar.js (+ sidebar.css if styles imported).
const webviewEntries = {
  sidebar: "webview/sidebar/main.ts",
  editor: "webview/editor/main.ts",
};

const webviewConfig = {
  ...baseOptions,
  entryPoints: webviewEntries,
  outdir: "media/webview",
  platform: "browser",
  format: "iife",
};

async function run() {
  const configs = [extensionConfig];
  if (Object.keys(webviewEntries).length > 0) {
    configs.push(webviewConfig);
  }

  if (watch) {
    const contexts = await Promise.all(configs.map((c) => esbuild.context(c)));
    await Promise.all(contexts.map((ctx) => ctx.watch()));
    console.log("[esbuild] watching for changes...");
  } else {
    await Promise.all(configs.map((c) => esbuild.build(c)));
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
