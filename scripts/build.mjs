import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, transform } from "esbuild";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "..");
const distDir = resolve(rootDir, "dist");

async function main() {
  await mkdir(distDir, { recursive: true });

  // 1. Bundle UI JS into memory and inline CSS + JS into a single CSP-safe HTML file
  const uiBundle = await build({
    entryPoints: [resolve(rootDir, "src/ui/main.ts")],
    bundle: true,
    format: "iife",
    target: ["es2022"],
    minify: true,
    write: false,
    platform: "browser",
  });

  const jsCode = uiBundle.outputFiles[0].text;
  const rawCss = await readFile(resolve(rootDir, "src/ui/styles.css"), "utf-8");
  const { code: cssCode } = await transform(rawCss, {
    loader: "css",
    minify: true,
  });
  const htmlTemplate = await readFile(
    resolve(rootDir, "src/ui/index.html"),
    "utf-8",
  );

  // Use function replacer so '$' patterns inside minified JS are never interpreted
  const finalHtml = htmlTemplate
    .replace("/*__INLINE_CSS__*/", () => cssCode)
    .replace("/*__INLINE_JS__*/", () => jsCode.replaceAll("</script>", "<\\/script>"));

  const viewerHtmlPath = resolve(distDir, "viewer.html");
  await writeFile(viewerHtmlPath, finalHtml, "utf-8");

  // 2. Bundle MCP stdio server into dist/server.mjs
  await build({
    entryPoints: [resolve(rootDir, "src/server.mjs")],
    bundle: true,
    format: "esm",
    target: ["node20"],
    platform: "node",
    outfile: resolve(distDir, "server.mjs"),
    banner: {
      js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
    },
  });

  const htmlKb = (Buffer.byteLength(finalHtml, "utf-8") / 1024).toFixed(1);
  console.log(`Built dist/viewer.html (${htmlKb} KB) and dist/server.mjs`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
