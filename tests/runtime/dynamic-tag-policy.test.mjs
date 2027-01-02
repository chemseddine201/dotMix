// Regression for dotMix 0.7.2: a dynamic tag (`<{~tag}>`) whose name came
// from data could create <script>, <style>, <iframe> and similar elements.
// The check runs before any DOM call, so no DOM library is needed.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDynamicElement } from "../../packages/runtime/dist/dom/control-flow.js";
import { BLOCKED_DYNAMIC_TAGS } from "../../packages/runtime/dist/security/dynamic-tag-policy.js";

describe("client dynamic tags refuse dangerous elements", () => {
  it("throws MIX_ERR_PARSE_SYNTAX for every blocked tag, in any letter case, and for a getter", () => {
    for (const tag of [...BLOCKED_DYNAMIC_TAGS, "SCRIPT", "IFrame"]) {
      assert.throws(
        () => createDynamicElement(tag),
        (error) => error.code === "MIX_ERR_PARSE_SYNTAX" && /is not allowed/.test(error.message),
        tag
      );
    }
    assert.throws(() => createDynamicElement(() => "script"), /is not allowed/);
  });

  it("the blocked list cannot be emptied at runtime", () => {
    assert.throws(() => BLOCKED_DYNAMIC_TAGS.delete("script"), TypeError);
    assert.throws(() => Set.prototype.delete.call(BLOCKED_DYNAMIC_TAGS, "script"), TypeError);
    assert.throws(() => createDynamicElement("script"), /is not allowed/);
  });
});
