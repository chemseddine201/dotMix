// The size report's import walker: static imports and re-exports are followed, dynamic imports counted.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { closure, moduleSpecifiers } from "../../tools/release/size-report.mjs";

const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/size-graph");

describe("size report import graph", () => {
  it("separates static and dynamic specifiers", () => {
    const { staticSpecifiers, dynamicSpecifiers } = moduleSpecifiers(`import x from "./x.js"; export * from "./y.js"; import("./z.js");`);
    assert.deepEqual(staticSpecifiers, ["./x.js", "./y.js"]);
    assert.deepEqual(dynamicSpecifiers, ["./z.js"]);
  });

  it("walks the static closure of an entry and lists externals", () => {
    const result = closure(path.join(fixture, "a.js"), new Map(), false);
    assert.deepEqual(result.files.map((file) => path.basename(file)), ["a.js", "b.js", "c.js"]);
    assert.deepEqual(result.externals, ["node:fs"]);
    assert.equal(result.dynamicImports, 1);
  });
});
