/* global AbortController, fetch, TextDecoder, setTimeout, window, document */
/**
 * Phase 0 re-audit slice B regressions (plan slices 4-6):
 *  4. Diagnostics: overlay span.file + dedupe, malformed-span LSP survival,
 *     partial diagnostic falls back to outer span, virtual-CSS / initial-load
 *     errors surface instead of silent css="" / bare 500.
 *  5. `check --json`: no false green (missing dir, bad target, unreadable),
 *     counts cover warnings/info, sorted output, full relative paths.
 *  6. `lint --fix`: cast collection + index round-trips parseable, no rewrites
 *     in strings/comments/<script>, regex-in-collection does not abandon later
 *     blocks, honest fixable/exit, atomic writes.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createDevServer, toDevErrorPayload } from "../../packages/cli/dist/dev.js";
import { fixSource, lintSource, runLint } from "../../packages/cli/dist/commands/lint.js";
import { OVERLAY_SCRIPT } from "../../packages/cli/dist/hmr-client/overlay.js";
import {
  MixLanguageService,
  spanToRange,
  diagnosticFromUnknownError,
} from "../../node_modules/@dotmix/language-server/dist/index.js";
import { parse } from "../../packages/compiler-frontend/dist/index.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cliBin = path.join(repoRoot, "packages/cli/dist/bin.js");
const BAD_SOURCE =
  "<div>\n  <p>ok</p>\n  <ul>\n  {#each items as item}\n    <li>{item}</li>\n  {/each}\n  </ul>\n</div>\n";

function tmpProject(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mix-reaudit-b-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

function runCheckJson(cwd, args) {
  const res = spawnSync(process.execPath, [cliBin, "check", ...args, "--json"], {
    cwd,
    encoding: "utf-8",
  });
  let parsed = null;
  try {
    parsed = JSON.parse(res.stdout);
  } catch {
    assert.fail(`check --json must emit JSON, status=${res.status} stdout=${res.stdout} stderr=${res.stderr}`);
  }
  return { res, parsed };
}

describe("reaudit slice B: diagnostics", () => {
  it("overlay payload uses diag.span.file (imported file), not the boundary", () => {
    const root = "/proj";
    const err = {
      diagnostic: {
        code: "MIX_ERR_PARSE_SYNTAX",
        message: "boom in imported file",
        span: {
          file: "/proj/src/components/Card.mix",
          start: { line: 7, column: 3, offset: 40 },
          end: { line: 7, column: 9, offset: 46 },
        },
      },
    };
    const payload = toDevErrorPayload(err, "/src/App.mix", root);
    assert.equal(payload.file, "/src/components/Card.mix");
    assert.equal(payload.line, 7);
    assert.equal(payload.column, 3);
    assert.equal(payload.code, "MIX_ERR_PARSE_SYNTAX");
    assert.notEqual(payload.frame, payload.message, "frame must not duplicate message");
  });

  it("partial diagnostic (no span) falls back to the outer span", () => {
    const err = {
      message: "outer message",
      span: {
        file: "/proj/src/Outer.mix",
        start: { line: 2, column: 5, offset: 10 },
        end: { line: 2, column: 8, offset: 13 },
      },
      diagnostic: { code: "MIX_X", message: "inner message" },
    };
    const payload = toDevErrorPayload(err, "/src/App.mix", "/proj");
    assert.equal(payload.file, "/src/Outer.mix");
    assert.equal(payload.line, 2);
    assert.equal(payload.column, 5);
    assert.equal(payload.message, "inner message");

    const diag = diagnosticFromUnknownError(err);
    assert.equal(diag.span.file, "/proj/src/Outer.mix");
    assert.equal(diag.span.start.line, 2);
    assert.equal(diag.message, "inner message");
  });

  it("malformed span never kills LSP diagnostics", () => {
    for (const bad of [undefined, null, {}, { start: null }, { start: { line: "x" }, end: {} }, "nope", 42]) {
      const range = spanToRange(bad);
      assert.ok(Number.isFinite(range.start.line) && range.start.line >= 0);
      assert.ok(Number.isFinite(range.start.character) && range.start.character >= 0);
      assert.ok(Number.isFinite(range.end.line) && Number.isFinite(range.end.character));
    }
    const diag = diagnosticFromUnknownError({
      diagnostic: { code: "MIX_X", message: "bad span", span: { start: { line: NaN } } },
      span: { file: "A.mix", start: { line: 3, column: 2, offset: 5 }, end: { line: 3, column: 4, offset: 7 } },
    });
    assert.equal(diag.span.start.line, 3, "malformed inner span falls back to outer");
    const service = new MixLanguageService();
    const diags = service.getDiagnostics("file:///app/Bad.mix", BAD_SOURCE);
    assert.ok(diags.some((d) => d.code === "MIX_ERR_PARSE_SYNTAX"));
  });

  it("overlay dedupes identical error pushes", async () => {
    const { Window } = await import("happy-dom");
    const browserWindow = new Window();
    const prev = {};
    for (const key of ["window", "document", "customElements", "HTMLElement", "requestAnimationFrame", "getComputedStyle", "fetch"]) {
      prev[key] = globalThis[key];
    }
    globalThis.window = browserWindow;
    globalThis.document = browserWindow.document;
    globalThis.customElements = browserWindow.customElements;
    globalThis.HTMLElement = browserWindow.HTMLElement;
    globalThis.requestAnimationFrame = browserWindow.requestAnimationFrame.bind(browserWindow);
    globalThis.getComputedStyle = browserWindow.getComputedStyle.bind(browserWindow);
    globalThis.fetch = () => Promise.reject(new Error("no frame in test"));
    try {
      browserWindow.document.body.innerHTML = "<div>app</div>";
      eval(OVERLAY_SCRIPT);
      const err = { code: "MIX_X", message: "same boom", file: "/src/App.mix", line: 4, column: 2 };
      window.__mix_show_error(err);
      window.__mix_show_error({ ...err });
      window.__mix_show_error({ ...err, message: "different boom" });
      const overlay = document.querySelector("mix-error-overlay");
      assert.ok(overlay, "overlay element exists");
      const pager = overlay.shadowRoot.querySelector(".pager-count");
      assert.ok(pager, "two distinct errors show a pager");
      assert.equal(pager.textContent.trim(), "2 / 2", "identical push deduped, distinct kept");
    } finally {
      document.querySelector("mix-error-overlay")?.remove();
      await browserWindow.happyDOM.close();
      for (const [key, value] of Object.entries(prev)) {
        if (value === undefined) delete globalThis[key];
        else globalThis[key] = value;
      }
    }
  });

  it("initial-load compile error surfaces diagnostic JSON + SSE overlay event, not bare 500", async () => {
    const dir = tmpProject({ "index.html": "<html><body></body></html>\n", "src/App.mix": BAD_SOURCE });
    const server = await createDevServer({ rootDir: dir, port: 0, silent: true });
    const controller = new AbortController();
    try {
      const sse = await fetch(`http://127.0.0.1:${server.port}/__mix_hmr`, { signal: controller.signal });
      const reader = sse.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      const errorEvent = (async () => {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return null;
          buffer += decoder.decode(value, { stream: true });
          for (const chunk of buffer.split("\n\n")) {
            if (!chunk.startsWith("data: ")) continue;
            const payload = JSON.parse(chunk.slice(6));
            if (payload.type === "error") return payload;
          }
        }
      })();
      await new Promise((resolve) => setTimeout(resolve, 50));
      const res = await fetch(`http://127.0.0.1:${server.port}/src/App.mix`);
      assert.equal(res.status, 500);
      const body = JSON.parse(await res.text());
      assert.equal(body.error.code, "MIX_ERR_PARSE_SYNTAX");
      assert.equal(body.error.file, "/src/App.mix");
      assert.equal(body.error.line, 4);
      const payload = await Promise.race([
        errorEvent,
        new Promise((_, reject) => setTimeout(() => reject(new Error("no SSE error event")), 5000)),
      ]);
      assert.equal(payload.error.code, "MIX_ERR_PARSE_SYNTAX");
      assert.equal(payload.error.file, "/src/App.mix");
    } finally {
      controller.abort();
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("virtual-CSS compile error surfaces via overlay call, not silent empty css", async () => {
    const dir = tmpProject({ "index.html": "<html><body></body></html>\n", "src/App.mix": BAD_SOURCE });
    const server = await createDevServer({ rootDir: dir, port: 0, silent: true });
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/src/App.mix?mix-css=1&scoped=1`);
      const text = await res.text();
      assert.match(text, /__mix_show_error/, `virtual CSS error must surface, got: ${text.slice(0, 300)}`);
      assert.match(text, /MIX_ERR_PARSE_SYNTAX/);
    } finally {
      await server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("reaudit slice B: check --json", () => {
  it("nonexistent target dir is error JSON + nonzero (no false green)", () => {
    const dir = tmpProject({ "src/App.mix": "<div>ok</div>\n" });
    try {
      const { res, parsed } = runCheckJson(dir, ["renamed-away"]);
      assert.notEqual(res.status, 0);
      assert.equal(parsed.success, false);
      assert.ok(parsed.errorsCount >= 1);
      assert.equal(parsed.errorsCount, parsed.diagnostics.filter((d) => d.severity === "error").length);
      assert.match(JSON.stringify(parsed.diagnostics), /renamed-away/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("bad targets still emit JSON: nonexistent .mix, plain .ts file, missing file", () => {
    const dir = tmpProject({ "src/App.mix": "<div>ok</div>\n", "foo.ts": "export const x = 1;\n" });
    try {
      for (const target of ["src/Gone.mix", "foo.ts", "gone.ts"]) {
        const { res, parsed } = runCheckJson(dir, [target]);
        assert.notEqual(res.status, 0, `${target} must not pass`);
        assert.equal(parsed.success, false, target);
        assert.ok(parsed.diagnostics.length >= 1, target);
        assert.ok(!parsed.diagnostics.some((d) => d.code === "ENOENT"), "fs errno must not leak as diagnostic code");
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("counts cover warnings, output sorted, full relative paths (no basename collisions)", () => {
    const dir = tmpProject({
      "src/App.mix": "<div>{unknownA}</div>\n",
      "src/nested/App.mix": "<div>{unknownC}</div>\n",
      "src/Zed.mix":
        "<script>const items = [];</script>\n<ul>{#each items as item (item.id)}<li>{item}</li>{/each}</ul>\n",
    });
    try {
      const { res, parsed } = runCheckJson(dir, ["src"]);
      assert.equal(res.status, 1);
      const bySeverity = (sev) => parsed.diagnostics.filter((d) => d.severity === sev).length;
      assert.equal(parsed.errorsCount, bySeverity("error"));
      assert.equal(parsed.warningsCount, bySeverity("warning"));
      assert.equal(parsed.infoCount, bySeverity("info"));
      assert.ok(parsed.warningsCount >= 1, `legacy-each warning must be counted: ${JSON.stringify(parsed)}`);
      const files = parsed.diagnostics.map((d) => d.span.file);
      assert.ok(files.includes("src/App.mix"), JSON.stringify(files));
      assert.ok(files.includes("src/nested/App.mix"), JSON.stringify(files));
      const sorted = [...parsed.diagnostics].sort((a, b) =>
        a.span.file.localeCompare(b.span.file) ||
        a.span.start.line - b.span.start.line ||
        a.span.start.column - b.span.start.column ||
        String(a.code).localeCompare(String(b.code)) ||
        a.message.localeCompare(b.message)
      );
      assert.deepEqual(parsed.diagnostics, sorted, "diagnostics sorted stably");
      assert.equal(parsed.schemaVersion, 1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("broken-symlink component surfaces as diagnostic JSON, not skipped green", () => {
    const dir = tmpProject({ "src/App.mix": "<div>ok</div>\n" });
    try {
      fs.symlinkSync(path.join(dir, "src", "does-not-exist.mix"), path.join(dir, "src", "Broken.mix"));
      const { res, parsed } = runCheckJson(dir, ["src"]);
      assert.notEqual(res.status, 0);
      assert.equal(parsed.success, false);
      assert.match(JSON.stringify(parsed.diagnostics), /Broken\.mix/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("reaudit slice B: lint --fix", () => {
  it("cast collection with index round-trips parseable", () => {
    const src = "{#each items as Item[] as item, idx (item.id)}<li>{idx}:{item.name}</li>{/each}";
    const out = fixSource(src);
    const node = parse(out.fixedText).template[0];
    assert.equal(node.type, "EachBlock");
    assert.equal(node.itemIdentifier, "item");
    assert.equal(node.indexIdentifier, "idx");
    assert.equal(node.explicitKey, true);
    assert.equal(node.rawKeyExpression, "item.id");
    assert.match(node.rawCollection, /items as Item\[\]/);

    const noKey = fixSource("{#each items as Item[] as item, idx}<li>{item}</li>{/each}");
    const node2 = parse(noKey.fixedText).template[0];
    assert.equal(node2.indexIdentifier, "idx");
    assert.match(node2.rawCollection, /items as Item\[\]/);
  });

  it("no rewrites inside strings, comments, or <script>", () => {
    const src = [
      "<script>",
      'const a = "{#if x}in script{/if}";',
      "// {#each items as item (item.id)} comment",
      "</script>",
      '<!-- {#if x} html comment {/if} -->',
      '<div title="{#if x}attr{/if}">{"{#each items as item (item.id)}"}</div>',
      "{#if ready}<p>ok</p>{/if}",
    ].join("\n");
    const out = fixSource(src);
    assert.ok(out.fixedText.includes('const a = "{#if x}in script{/if}";'), out.fixedText);
    assert.ok(out.fixedText.includes("// {#each items as item (item.id)} comment"), out.fixedText);
    assert.ok(out.fixedText.includes("<!-- {#if x} html comment {/if} -->"), out.fixedText);
    assert.ok(out.fixedText.includes('title="{#if x}attr{/if}"'), out.fixedText);
    assert.ok(out.fixedText.includes('{"{#each items as item (item.id)}"}'), out.fixedText);
    assert.ok(out.fixedText.includes("{if ready}<p>ok</p>{endif}"), "real legacy block still fixed");
    assert.equal(out.fixedCount, 2);
    const issues = lintSource(src, "A.mix");
    assert.equal(
      issues.filter((i) => i.rule === "deprecated-control-flow").length,
      2,
      `only the real block is reported: ${JSON.stringify(issues)}`
    );
  });

  it("regex in collection does not abandon later blocks", () => {
    const src =
      "{#each items.filter((x) => /}/.test(x.name)) as item (item.id)}<li>{item.name}</li>{/each}" +
      "{#each rows as row (row.id)}<li>{row.title}</li>{/each}";
    const out = fixSource(src);
    assert.ok(!out.fixedText.includes("{#each"), out.fixedText);
    assert.ok(!out.fixedText.includes("{/each}"), out.fixedText);
    const first = parse(out.fixedText).template[0];
    assert.equal(first.type, "EachBlock");
    assert.equal(first.rawKeyExpression, "item.id");
  });

  it("unfixable headers are honest: fixable=false and --fix run fails", () => {
    const src = "{#each items as { id }, idx (id)}<li>{id}</li>{/each}\n";
    const issues = lintSource(src, "A.mix").filter((i) => i.rule === "deprecated-control-flow");
    assert.ok(issues.length >= 1);
    assert.equal(issues[0].fixable, false, `unrecognisable header must not claim fixable: ${JSON.stringify(issues)}`);

    const dir = tmpProject({ "src/A.mix": src });
    try {
      const result = runLint(path.join(dir, "src"), true);
      assert.equal(result.success, false, "unfixable legacy syntax must not exit green after --fix");
      assert.equal(fs.readFileSync(path.join(dir, "src", "A.mix"), "utf-8").includes("{#each"), true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("atomic write: symlink preserved, target updated, no temp files left", () => {
    const dir = tmpProject({
      "real/A.mix": "{#if ready}<p>ok</p>{/if}\n",
    });
    try {
      fs.mkdirSync(path.join(dir, "src"));
      fs.symlinkSync(path.join(dir, "real", "A.mix"), path.join(dir, "src", "A.mix"));
      const result = runLint(path.join(dir, "src"), true);
      assert.equal(result.success, true, JSON.stringify(result.issues));
      assert.ok(fs.lstatSync(path.join(dir, "src", "A.mix")).isSymbolicLink(), "symlink not replaced");
      assert.match(fs.readFileSync(path.join(dir, "real", "A.mix"), "utf-8"), /\{if ready\}/);
      for (const sub of ["src", "real"]) {
        const leftovers = fs.readdirSync(path.join(dir, sub)).filter((n) => n.includes(".tmp"));
        assert.deepEqual(leftovers, [], `no temp leftovers in ${sub}`);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
