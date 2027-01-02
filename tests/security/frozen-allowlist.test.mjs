// Regression for dotMix 0.7.2: FrozenSet extended Set, so
// Set.prototype.delete.call(URL_ATTRIBUTES, "href") removed the entry and a
// javascript: href was accepted afterwards. No DOM library is needed.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { URL_ATTRIBUTES, setAttribute } from "../../packages/runtime/dist/dom/attributes.js";
import { frozenSet } from "../../packages/runtime/dist/security/url-policy.js";
import { fakeElement, captureWarnings } from "../support/fake-dom.mjs";

describe("security allowlists are immutable", () => {
  it("native Set methods cannot modify an allowlist", () => {
    for (const method of ["add", "delete", "clear"]) {
      assert.throws(() => Set.prototype[method].call(URL_ATTRIBUTES, "href"), TypeError, method);
    }
    assert.throws(() => URL_ATTRIBUTES.delete("href"), TypeError);
    assert.ok(URL_ATTRIBUTES.has("href"));
  });

  it("a javascript: href is still rejected after an attempted bypass", () => {
    try {
      Set.prototype.delete.call(URL_ATTRIBUTES, "href");
    } catch {
      // expected: the allowlist has no native Set storage
    }
    const el = fakeElement("A");
    captureWarnings(() => setAttribute(el, "href", "javascript:alert(1)"));
    assert.notEqual(el.getAttribute("href"), "javascript:alert(1)");
  });

  it("reads behave like a Set", () => {
    const list = frozenSet(["a", "b"]);
    assert.equal(list.size, 2);
    assert.deepEqual([...list], ["a", "b"]);
    assert.deepEqual([...list.keys()], ["a", "b"]);
    assert.deepEqual(new Set(list), new Set(["a", "b"]));
    const seen = [];
    list.forEach((v) => seen.push(v));
    assert.deepEqual(seen, ["a", "b"]);
    assert.ok(Object.isFrozen(list));
  });
});
