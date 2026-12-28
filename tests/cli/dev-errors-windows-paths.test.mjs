// The overlay payload (toDevErrorPayload) must map a span file under the project root to a
// root-relative path on every platform. On Windows node:path resolves a drive-less root such as
// "/proj" to "D:\proj", so comparing it with a drive-less span file "/proj/src/…" never matched and
// the payload kept the absolute path: the two Windows-only CI failures in
// tests/cli/phase0-reaudit-slice-b.test.mjs on 4d3ab92. This test runs the module with Windows path
// semantics (node:path mapped to path.win32 by a loader hook) so the case is checked on every OS.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const devErrorsUrl = pathToFileURL(path.join(repoRoot, "packages/cli/dist/dev-errors.js")).href;

const HOOKS = `
import { win32 as winPath } from "node:path";
const WIN32 = "mix-test-win32-path:";
export async function resolve(specifier, context, next) {
  if ((specifier === "node:path" || specifier === "path") && context.parentURL !== WIN32) {
    return { url: WIN32, shortCircuit: true };
  }
  return next(specifier, context);
}
export async function load(url, context, next) {
  if (url !== WIN32) return next(url, context);
  const names = Object.keys(winPath).filter((n) => n !== "default");
  const source = 'import * as nodePath from "node:path";\\nconst w = nodePath.win32;\\nexport default { ...w, resolve: (...parts) => w.resolve("D:\\\\cwd", ...parts) };\\n' +
    names.filter((n) => n !== "resolve").map((n) => "export const " + n + " = w[" + JSON.stringify(n) + "];").join("\\n") +
    // A Windows process has a drive in its working directory, so a drive-less path resolves onto it.
    '\\nexport const resolve = (...parts) => w.resolve("D:\\\\cwd", ...parts);';
  return { format: "module", source, shortCircuit: true };
}`;

const PROBE = `
import { register } from "node:module";
register("data:text/javascript," + encodeURIComponent(${JSON.stringify(HOOKS)}));
const { toDevErrorPayload } = await import(${JSON.stringify(devErrorsUrl)});
const span = (file) => ({ file, start: { line: 7, column: 3, offset: 40 }, end: { line: 7, column: 9, offset: 46 } });
const out = {
  sep: (await import("node:path")).sep,
  driveLess: toDevErrorPayload({ diagnostic: { code: "X", message: "m", span: span("/proj/src/components/Card.mix") } }, "/src/App.mix", "/proj").file,
  outerSpan: toDevErrorPayload({ message: "o", span: span("/proj/src/Outer.mix"), diagnostic: { code: "X", message: "i" } }, "/src/App.mix", "/proj").file,
  driveLowerCase: toDevErrorPayload({ diagnostic: { code: "X", message: "m", span: span("d:\\\\work\\\\app\\\\src\\\\Card.mix") } }, "/src/App.mix", "D:\\\\work\\\\app").file,
  backslashes: toDevErrorPayload({ diagnostic: { code: "X", message: "m", span: span("D:\\\\work\\\\app\\\\src\\\\a\\\\B.mix") } }, "/src/App.mix", "D:\\\\work\\\\app").file,
  outsideRoot: toDevErrorPayload({ diagnostic: { code: "X", message: "m", span: span("E:\\\\lib\\\\C.mix") } }, "/src/App.mix", "D:\\\\work\\\\app").file,
  root: toDevErrorPayload({ diagnostic: { code: "X", message: "m", span: span("D:\\\\work\\\\app") } }, "/src/App.mix", "D:\\\\work\\\\app").file
};
process.stdout.write(JSON.stringify(out));
`;

describe("toDevErrorPayload with Windows path semantics", () => {
  it("maps span files under the project root to root-relative paths", () => {
    const res = spawnSync(process.execPath, ["--input-type=module", "-e", PROBE], { encoding: "utf-8" });
    assert.equal(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout);
    assert.equal(out.sep, "\\", "the probe runs with path.win32");
    assert.equal(out.driveLess, "/src/components/Card.mix");
    assert.equal(out.outerSpan, "/src/Outer.mix");
    assert.equal(out.driveLowerCase, "/src/Card.mix");
    assert.equal(out.backslashes, "/src/a/B.mix");
    assert.equal(out.outsideRoot, "E:/lib/C.mix");
    assert.equal(out.root, "/src/App.mix");
  });
});
