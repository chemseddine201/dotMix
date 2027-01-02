import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { create, build } from "../../node_modules/@dotmix/cli/dist/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliBinPath = path.resolve(__dirname, "../../packages/cli/dist/bin.js");

describe(": Production Bundler, Lazy Route Code-Splitting, Minification, Hashed Assets & Bundle Report", () => {
  it("1. build() emits one content-hashed module per source module, an import map with modulepreload, the hashed stylesheet and bundle-report.json", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mix-build-bundle-"));
    const appDir = path.join(tmpDir, "bundle-app");

    try {
      create({
        projectName: "bundle-app",
        targetDir: appDir,
        template: "standard",
        typescript: true,
        styleFormat: "scss"
      });

      const inDir = path.join(appDir, "src");
      const outDir = path.join(appDir, "dist");
      const res = build({ inDir, outDir });

      assert.strictEqual(res.success, true);
      assert.ok(res.bundleReport, "build() must return a bundleReport object");
      assert.ok(Array.isArray(res.bundleReport.chunks), "bundleReport.chunks must be an array");
      assert.ok(Array.isArray(res.bundleReport.assets), "bundleReport.assets must be an array");
      assert.ok(res.bundleReport.totalBytes > 0, "bundleReport.totalBytes must be > 0");
      assert.ok(res.bundleReport.totalGzipBytes > 0, "bundleReport.totalGzipBytes must be > 0");
      assert.ok(
        typeof res.bundleReport.reportText === "string" && res.bundleReport.reportText.includes("gzip"),
        "bundleReport.reportText must contain a formatted size table with gzip sizes"
      );

      // Verify dist/bundle-report.json exists on disk
      const reportJsonPath = path.join(outDir, "bundle-report.json");
      assert.ok(fs.existsSync(reportJsonPath), "dist/bundle-report.json must be emitted");

      // Verify hashed entry chunk and lazy route chunks in dist/assets/
      const assetsDir = path.join(outDir, "assets");
      assert.ok(fs.existsSync(assetsDir), "dist/assets/ directory must exist");
      const assetFiles = fs.readdirSync(assetsDir);

      const mainChunk = assetFiles.find((f) => /^main-[a-f0-9]{8}\.js$/.test(f));
      assert.ok(mainChunk, `Expected hashed main-<hash>.js chunk in dist/assets/, got: ${assetFiles.join(", ")}`);

      const pagesDirectory = path.join(assetsDir, "pages");
      const pageFiles = fs.existsSync(pagesDirectory) ? fs.readdirSync(pagesDirectory) : [];
      const tasksChunks = pageFiles.filter((f) => /^TasksPage-[a-f0-9]{8}\.js$/.test(f));
      const formsChunks = pageFiles.filter((f) => /^FormsPage-[a-f0-9]{8}\.js$/.test(f));
      assert.strictEqual(tasksChunks.length, 1, `Expected one module assets/pages/TasksPage-<hash>.js, got: ${pageFiles.join(", ")}`);
      assert.strictEqual(formsChunks.length, 1, `Expected one module assets/pages/FormsPage-<hash>.js, got: ${pageFiles.join(", ")}`);
      const tasksChunk = tasksChunks[0];
      const formsChunk = formsChunks[0];

      const cssAsset = assetFiles.find((f) => /^styles-[a-f0-9]{8}\.css$/.test(f));
      assert.ok(cssAsset, `Expected hashed CSS bundle styles-<hash>.css, got: ${assetFiles.join(", ")}`);

      // The import map of index.html maps every unhashed module URL to its hashed file, and the
      // entry's static graph (which reaches both pages) is preloaded.
      const indexHtml = fs.readFileSync(path.join(outDir, "index.html"), "utf-8");
      const importMapStart = indexHtml.indexOf('<script type="importmap">') + '<script type="importmap">'.length;
      const importMap = JSON.parse(indexHtml.slice(importMapStart, indexHtml.indexOf("</script>", importMapStart)));
      assert.strictEqual(importMap.imports["/assets/main.js"], `/assets/${mainChunk}`);
      assert.strictEqual(importMap.imports["/assets/pages/TasksPage.js"], `/assets/pages/${tasksChunk}`);
      assert.strictEqual(importMap.imports["/assets/pages/FormsPage.js"], `/assets/pages/${formsChunk}`);
      assert.ok(indexHtml.includes(`<link rel="modulepreload" href="/assets/pages/${tasksChunk}">`), "TasksPage must be preloaded");
      assert.ok(indexHtml.includes(`<link rel="modulepreload" href="/assets/pages/${formsChunk}">`), "FormsPage must be preloaded");
      assert.ok(indexHtml.includes(`<script type="module" src="/assets/${mainChunk}"></script>`), "index.html must load the hashed entry");

      // No emitted module contains file:// specifiers, and the report lists every emitted module
      const emittedModules = fs
        .readdirSync(assetsDir, { recursive: true })
        .filter((f) => String(f).endsWith(".js"))
        .map((f) => String(f).split(path.sep).join("/"));
      for (const emittedModule of emittedModules) {
        const moduleCode = fs.readFileSync(path.join(assetsDir, emittedModule), "utf-8");
        assert.strictEqual(moduleCode.includes("file://"), false, `${emittedModule} must not contain file:// specifiers`);
      }
      const reportedFiles = res.bundleReport.chunks.map((chunk) => chunk.file).sort();
      assert.deepStrictEqual(reportedFiles, emittedModules.map((f) => `assets/${f}`).sort());
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("2. CLI `mix build src dist` prints the bundle-size report to stdout", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mix-cli-build-report-"));
    const appDir = path.join(tmpDir, "cli-app");

    try {
      create({
        projectName: "cli-app",
        targetDir: appDir,
        typescript: false,
        styleFormat: "css"
      });

      const proc = spawnSync(
        globalThis.process.execPath,
        [cliBinPath, "build", "src", "dist"],
        { cwd: appDir, encoding: "utf-8" }
      );

      assert.strictEqual(proc.status, 0, `mix build exited with ${proc.status}: ${proc.stderr}`);
      assert.ok(
        proc.stdout.includes("Bundle Size Report") && proc.stdout.includes("gzip"),
        `Expected CLI stdout to print Bundle Size Report with gzip metrics, got:\n${proc.stdout}`
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
  it("3. vendor copying follows imported subpaths only and bundle report counts vendor modules", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mix-build-vendor-closure-"));
    const appDir = path.join(tmpDir, "core-app");
    try {
      fs.mkdirSync(path.join(appDir, "src"), { recursive: true });
      fs.writeFileSync(path.join(appDir, "index.html"), '<!DOCTYPE html><html><head><title>Core</title></head><body><div id="app"></div><script type="module" src="/src/main.ts"></script></body></html>');
      fs.writeFileSync(path.join(appDir, "src", "main.ts"), 'import { signal } from "@dotmix/runtime/core";\nconst count = signal(0);\nconsole.log(count());\n');
      const outDir = path.join(appDir, "dist");
      const res = build({ inDir: path.join(appDir, "src"), outDir });
      assert.strictEqual(res.success, true);
      const vendorFiles = fs.readdirSync(path.join(outDir, "vendor"), { recursive: true }).map(String);
      // Flat host-safe layout: no "@scope" directory and no reproduced dist/ segment,
      // and every import-map vendor URL must exist as a copied file.
      assert.ok(vendorFiles.some((f) => f.endsWith(path.join("dotmix-runtime", "core", "index.js"))));
      assert.strictEqual(vendorFiles.some((f) => f.includes("@dotmix")), false);
      assert.strictEqual(vendorFiles.some((f) => f.includes(`${path.sep}dist${path.sep}`)), false);
      const vendorIndexHtml = fs.readFileSync(path.join(outDir, "index.html"), "utf-8");
      const vendorImportMapStart = vendorIndexHtml.indexOf('<script type="importmap">') + '<script type="importmap">'.length;
      const vendorImportMap = JSON.parse(vendorIndexHtml.slice(vendorImportMapStart, vendorIndexHtml.indexOf("</script>", vendorImportMapStart)));
      for (const target of Object.values(vendorImportMap.imports)) {
        if (target.startsWith("/vendor/")) {
          assert.ok(fs.existsSync(path.join(outDir, target)), `import-map target must exist in dist: ${target}`);
        }
      }
      assert.strictEqual(vendorFiles.some((f) => f.includes(`${path.sep}permissions${path.sep}`)), false);
      assert.strictEqual(vendorFiles.some((f) => f.includes(`${path.sep}sync${path.sep}`)), false);
      assert.strictEqual(vendorFiles.some((f) => f.includes(`${path.sep}helpers${path.sep}`)), false);
      assert.ok(res.bundleReport.assets.some((asset) => asset.file.startsWith("vendor/")));
      assert.ok(res.bundleReport.totalBytes > res.bundleReport.chunks.reduce((sum, chunk) => sum + chunk.sizeBytes, 0));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("4. default minimal counter uses narrow core/dom imports and excludes optional permissions/forms vendor code", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mix-build-minimal-"));
    const appDir = path.join(tmpDir, "minimal-app");
    try {
      create({ projectName: "minimal-app", targetDir: appDir, typescript: true, styleFormat: "css" }); // default template is minimal in 1.0
      const main = fs.readFileSync(path.join(appDir, "src", "main.ts"), "utf-8");
      const app = fs.readFileSync(path.join(appDir, "src", "App.tix"), "utf-8");
      assert.ok(main.includes('from "@dotmix/runtime/dom/mount"'));
      assert.ok(app.includes('from "@dotmix/runtime/core"'));
      assert.ok(app.includes("Count:"));
      const outDir = path.join(appDir, "dist");
      const res = build({ inDir: path.join(appDir, "src"), outDir });
      assert.strictEqual(res.success, true);
      const vendorFiles = fs.readdirSync(path.join(outDir, "vendor"), { recursive: true }).map(String);
      assert.strictEqual(vendorFiles.some((f) => f.includes(`${path.sep}permissions${path.sep}`)), false);
      assert.strictEqual(vendorFiles.some((f) => f.includes(`${path.sep}forms${path.sep}`)), false);
      const emitted = fs.readdirSync(path.join(outDir, "assets"), { recursive: true }).filter((f) => String(f).endsWith(".js"));
      const code = emitted.map((f) => fs.readFileSync(path.join(outDir, "assets", String(f)), "utf-8")).join("\n");
      assert.equal(code.includes('from "@dotmix/runtime"'), false);
      assert.ok(code.includes("@dotmix/runtime/core/primitives"));
      assert.ok(code.includes("@dotmix/runtime/dom/nodes"));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

});
