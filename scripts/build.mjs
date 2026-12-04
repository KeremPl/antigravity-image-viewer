import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, transform } from "esbuild";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "..");
const distDir = resolve(rootDir, "dist");

async function buildSingleHtml({ entryTs, cssPath, htmlPath, outHtmlPath }) {
  const uiBundle = await build({
    entryPoints: [entryTs],
    bundle: true,
    format: "iife",
    target: ["es2022"],
    minify: true,
    write: false,
    platform: "browser",
  });

  const jsCode = uiBundle.outputFiles[0].text;
  const rawCss = await readFile(cssPath, "utf-8");
  const { code: cssCode } = await transform(rawCss, {
    loader: "css",
    minify: true,
  });
  const htmlTemplate = await readFile(htmlPath, "utf-8");

  const finalHtml = htmlTemplate
    .replace("/*__INLINE_CSS__*/", () => cssCode)
    .replace("/*__INLINE_JS__*/", () =>
      jsCode.replaceAll("</script>", "<\\/script>"),
    );

  await writeFile(outHtmlPath, finalHtml, "utf-8");
  return (Buffer.byteLength(finalHtml, "utf-8") / 1024).toFixed(1);
}

async function main() {
  await mkdir(distDir, { recursive: true });

  const [viewerKb, galleryKb] = await Promise.all([
    buildSingleHtml({
      entryTs: resolve(rootDir, "src/ui/main.ts"),
      cssPath: resolve(rootDir, "src/ui/styles.css"),
      htmlPath: resolve(rootDir, "src/ui/index.html"),
      outHtmlPath: resolve(distDir, "viewer.html"),
    }),
    buildSingleHtml({
      entryTs: resolve(rootDir, "src/gallery/main.ts"),
      cssPath: resolve(rootDir, "src/gallery/styles.css"),
      htmlPath: resolve(rootDir, "src/gallery/index.html"),
      outHtmlPath: resolve(distDir, "gallery.html"),
    }),
  ]);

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

  console.log(
    `Built dist/viewer.html (${viewerKb} KB), dist/gallery.html (${galleryKb} KB), and dist/server.mjs`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
