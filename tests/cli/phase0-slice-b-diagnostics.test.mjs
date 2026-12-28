/* global AbortController, fetch, TextDecoder, setTimeout */
/**
 * Phase 0 slice B regressions:
 *  #12 diagnostic span unwrapping (.diagnostic.span) in dev overlay + LSP
 *  #14 `mix check --json` reports real diagnostics and counts
 *  #15 `mix lint --fix` preserves {#each} explicit keys
 *  #25 root `serve` script points at an existing target (or is removed)
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createDevServer } from "../../packages/cli/dist/dev.js";
import { fixSource } from "../../packages/cli/dist/commands/lint.js";
import { MixLanguageService } from "../../node_modules/@dotmix/language-server/dist/index.js";
import { parse } from "../../packages/compiler-frontend/dist/index.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const cliBin = path.join(repoRoot, "packages/cli/dist/bin.js");

// Parse error (unkeyed legacy {#each}); diagnostic.span starts at line 4, column 18.
const BAD_SOURCE = "<div>\n  <p>ok</p>\n  <ul>\n  {#each items as item}\n    <li>{item}</li>\n  {/each}\n  </ul>\n</div>\n";

describe("phase0 slice B", () => {
  it("#12 LSP: thrown MixDiagnosticError keeps code and .diagnostic.span range", () => {
    const service = new MixLanguageService();
    const diags = service.getDiagnostics("file:///app/Bad.mix", BAD_SOURCE);
    const diag = diags.find((d) => d.code === "MIX_ERR_PARSE_SYNTAX");
    assert.ok(diag, `expected MIX_ERR_PARSE_SYNTAX diagnostic, got ${JSON.stringify(diags)}`);
    assert.equal(diag.range.start.line, 3, "0-based line of the {#each} header");
    assert.equal(diag.range.start.character, 17, "0-based column from diagnostic.span");
    assert.match(diag.message, /explicit '\(key\)'/);
    assert.doesNotMatch(diag.message, /^\[MIX_/, "message must not duplicate the code prefix");
  });

  it("#12 dev overlay: SSE error payload carries .diagnostic.span line/column", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mix-sliceb-dev-"));
    fs.mkdirSync(path.join(tmpDir, "src"));
    fs.writeFileSync(path.join(tmpDir, "index.html"), "<html><body></body></html>\n");
    const appPath = path.join(tmpDir, "src", "App.mix");
    fs.writeFileSync(appPath, BAD_SOURCE);
    const server = await createDevServer({ rootDir: tmpDir, port: 0, silent: true });
    const controller = new AbortController();
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/__mix_hmr`, {
        signal: controller.signal,
      });
      assert.equal(res.status, 200);
      const reader = res.body.getReader();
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
      // Give the SSE client a tick to register, then trigger recompilation.
      await new Promise((resolve) => setTimeout(resolve, 50));
      server.notifyFileChange(appPath);
      const payload = await Promise.race([
        errorEvent,
        new Promise((_, reject) => setTimeout(() => reject(new Error("no SSE error event")), 5000)),
      ]);
      assert.equal(payload.error.code, "MIX_ERR_PARSE_SYNTAX");
      assert.equal(payload.error.line, 4, "1-based line from diagnostic.span");
      assert.equal(payload.error.column, 18, "1-based column from diagnostic.span");
      assert.doesNotMatch(payload.error.message, /^\[MIX_/, "message must not duplicate the code prefix");
    } finally {
      controller.abort();
      await server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("#14 mix check --json: real diagnostics array and counts", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mix-sliceb-check-"));
    try {
      fs.mkdirSync(path.join(tmpDir, "src"));
      fs.writeFileSync(
        path.join(tmpDir, "src", "App.mix"),
        "<div>\n<p>{unknownA}</p>\n<p>{unknownB}</p>\n</div>\n"
      );
      const res = spawnSync(process.execPath, [cliBin, "check", "src", "--json"], {
        cwd: tmpDir,
        encoding: "utf-8",
      });
      assert.equal(res.status, 1, `${res.stdout}\n${res.stderr}`);
      const parsed = JSON.parse(res.stdout);
      assert.equal(parsed.success, false);
      assert.ok(Array.isArray(parsed.diagnostics), "diagnostics must be an array");
      assert.ok(parsed.diagnostics.length >= 2, `expected >=2 diagnostics, got ${res.stdout}`);
      const errors = parsed.diagnostics.filter((d) => d.severity === "error");
      const warnings = parsed.diagnostics.filter((d) => d.severity === "warning");
      assert.equal(parsed.errorsCount, errors.length, "errorsCount must match diagnostics");
      assert.equal(parsed.warningsCount, warnings.length, "warningsCount must match diagnostics");
      assert.ok(errors.length >= 2, "both unresolved identifiers must be reported");
      for (const diag of errors) {
        assert.equal(diag.code, "MIX_ERR_UNRESOLVED_IDENTIFIER");
        assert.ok(diag.span?.start?.line >= 1, "diagnostic keeps its span");
        assert.ok(typeof diag.message === "string" && diag.message.length > 0);
      }
      const lines = errors.map((d) => d.span.start.line).sort();
      assert.deepEqual(lines.slice(0, 2), [2, 3]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("#15 lint --fix: {#each} explicit key is preserved (with and without index)", () => {
    const withIndex = fixSource(
      "{#each items as item, idx (item.id)}<li>{idx}: {item.name}</li>{/each}"
    );
    assert.match(withIndex.fixedText, /\{each \(item, idx, item\.id\) in items\}/);
    assert.match(withIndex.fixedText, /\{endeach\}/);

    const withoutIndex = fixSource(
      "{#each items() as item (item.id)}<li>{item.name}</li>{/each}"
    );
    assert.ok(
      withoutIndex.fixedText.includes("item.id"),
      `key expression must survive --fix, got: ${withoutIndex.fixedText}`
    );
    // The rewritten header must still parse as an explicit-key each block.
    const node = parse(withoutIndex.fixedText).template[0];
    assert.equal(node.type, "EachBlock");
    assert.equal(node.explicitKey, true);
    assert.equal(node.rawKeyExpression, "item.id");
    assert.equal(node.itemIdentifier, "item");
    assert.equal(node.indexIdentifier, null);

    const nestedKey = fixSource(
      "{#each rows as row, i (row.key())}<li>{row.title}</li>{/each}"
    );
    assert.match(nestedKey.fixedText, /\{each \(row, i, row\.key\(\)\) in rows\}/);
  });

  it("#25 root serve script targets an existing file (or is absent)", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf-8"));
    const serve = pkg.scripts?.serve;
    if (serve === undefined) return; // removing the broken script is acceptable
    const match = serve.match(/(?:^|\s)([\w./-]+\.mjs)(?:\s|$)/);
    assert.ok(match, `serve script must reference a .mjs target, got: ${serve}`);
    assert.ok(
      fs.existsSync(path.join(repoRoot, match[1])),
      `serve target must exist: ${match[1]}`
    );
  });
});
