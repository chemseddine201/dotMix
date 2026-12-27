// Every diagnostic code has metadata (CP-8), and the CLI formatter's branches are pinned.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DiagnosticCodes,
  formatDiagnosticCodeFrame
} from "../../packages/diagnostics/dist/index.js";
import { getDiagnosticMetadata } from "../../packages/cli/dist/diagnostics-metadata.js";
import { formatCliDiagnostic } from "../../packages/cli/dist/format-diagnostic.js";

describe("diagnostic metadata completeness (CP-8)", () => {
  it("every code in DiagnosticCodes has metadata with a matching code, a severity, a message and a hint", () => {
    const missing = [];
    for (const code of Object.values(DiagnosticCodes)) {
      const metadata = getDiagnosticMetadata(code);
      if (!metadata) {
        missing.push(code);
        continue;
      }
      assert.equal(metadata.code, code);
      assert.ok(["error", "warning", "info"].includes(metadata.severity), code);
      assert.ok(metadata.message.trim().length > 10, `${code} message`);
      assert.ok(metadata.hint.trim().length > 10, `${code} hint`);
      assert.ok(Object.isFrozen(metadata), `${code} metadata is frozen`);
    }
    assert.deepEqual(missing, []);
  });

  it("severity follows the code prefix (WARN codes warn, ERR/SEC/INTERNAL codes are errors)", () => {
    for (const code of Object.values(DiagnosticCodes)) {
      const { severity } = getDiagnosticMetadata(code);
      if (code.startsWith("MIX_WARN_")) assert.equal(severity, "warning", code);
      if (/^MIX_(ERR|SEC|INTERNAL)_/.test(code)) assert.equal(severity, "error", code);
    }
  });

  it("answers undefined for an unknown code", () => {
    assert.equal(getDiagnosticMetadata("MIX_ERR_DOES_NOT_EXIST"), undefined);
  });
});

describe("formatCliDiagnostic", () => {
  const span = { start: { line: 2, column: 3, offset: 10 }, end: { line: 2, column: 6, offset: 13 }, file: "src/App.mix" };
  const source = "<div>\n  {oops}\n</div>";

  it("formats an error with code frame, component stack, hints and docs link", () => {
    const text = formatCliDiagnostic(
      { code: "MIX_ERR_UNRESOLVED_IDENTIFIER", message: "Unresolved identifier 'oops'.", severity: "error", span, notes: ["Declare it.", "Or import it."] },
      source,
      ["App", "Page"]
    );
    assert.equal(
      text,
      [
        "[ERROR] MIX_ERR_UNRESOLVED_IDENTIFIER at src/App.mix:2:3: Unresolved identifier 'oops'.",
        "  1 | <div>\n> 2 |   {oops}\n    |   ^^^\n  3 | </div>",
        "  Component stack:\n    in App\n    in Page",
        "  Hint: Declare or import the name in the component <script>, check its spelling, or make sure the loop or block variable is in scope at this point.",
        "  Hint: Declare it.",
        "  Hint: Or import it.",
        "  Docs: https://dotmix.dev/docs/errors#MIX_ERR_UNRESOLVED_IDENTIFIER"
      ].join("\n")
    );
  });

  it("uses WARN and INFO prefixes, <anonymous> without a file, and no frame without source", () => {
    const anonymous = { start: { line: 1, column: 1, offset: 0 }, end: { line: 1, column: 1, offset: 0 } };
    assert.equal(
      formatCliDiagnostic({ code: "MIX_WARN_MEMO_EMPTY_DEPS", message: "m", severity: "warning", span: anonymous }),
      "[WARN] MIX_WARN_MEMO_EMPTY_DEPS at <anonymous>:1:1: m\n  Hint: Use `{once}` or `<Once>` for a static snapshot that never updates.\n  Docs: https://dotmix.dev/docs/errors#MIX_WARN_MEMO_EMPTY_DEPS"
    );
    assert.match(formatCliDiagnostic({ code: "X", message: "m", severity: "info", span: anonymous }, undefined, []), /^\[INFO\] X at <anonymous>:1:1: m\n {2}Docs:/);
  });

  it("code frame: a multi-line span gets a single caret, context is clamped to the file", () => {
    const multi = { start: { line: 1, column: 2, offset: 1 }, end: { line: 3, column: 1, offset: 20 } };
    assert.equal(formatDiagnosticCodeFrame("abc\ndef\nghi", multi, 0), "> 1 | abc\n    |  ^");
    assert.equal(formatDiagnosticCodeFrame("one", { start: { line: 1, column: 1, offset: 0 }, end: { line: 1, column: 4, offset: 3 } }), "> 1 | one\n    | ^^^");
  });
});
