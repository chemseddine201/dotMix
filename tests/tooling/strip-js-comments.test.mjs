// tools/build/strip-js-comments.mjs: built JS loses comments, .d.ts keeps JSDoc, lines stay put.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { stripJsComments } from "../../tools/build/strip-js-comments.mjs";

describe("stripJsComments", () => {
  it("removes JSDoc and line comments but keeps line numbers", () => {
    const input = "/**\n * Adds.\n */\nexport function add(a, b) {\n  // sum\n  return a + b; // done\n}\n";
    assert.equal(
      stripJsComments(input),
      "\n\n\nexport function add(a, b) {\n\n  return a + b;\n}\n"
    );
  });

  it("never touches comment-like text in strings, templates or regex literals", () => {
    const input =
      "const a = \"/* not a comment */\";\nconst b = `// also not ${x}`;\nconst r = /\\/\\//;\nfoo();\n";
    assert.equal(stripJsComments(input), input);
  });

  it("keeps the shebang, important comments and the sourceMappingURL trailer", () => {
    const input =
      "#!/usr/bin/env node\n//! license\n/*! banner */\n/** doc */\nmain();\n//# sourceMappingURL=main.js.map\n";
    assert.equal(
      stripJsComments(input),
      "#!/usr/bin/env node\n//! license\n/*! banner */\n\nmain();\n//# sourceMappingURL=main.js.map\n"
    );
  });

  it("separates tokens a block comment kept apart and is idempotent", () => {
    const once = stripJsComments("const value = a/* op */+b;\nconst other = x/*y*/z;\n");
    assert.equal(once, "const value = a+b;\nconst other = x z;\n");
    assert.equal(stripJsComments(once), once);
  });

  it("removes comments inside objects, parameters and template substitutions", () => {
    const input = "const o = { /* in */ a: 1 };\nfunction f(/* param */ x) { return `v=${/* inner */ x}`; }\n";
    assert.equal(stripJsComments(input), "const o = { a: 1 };\nfunction f(x) { return `v=${x}`; }\n");
  });
});
