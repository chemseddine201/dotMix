// Regression for dotMix 0.7.2: the mix-html Trusted Types policy was created
// but setTrustedHtml assigned the raw string, so every mix-html sink failed
// under the CSP `require-trusted-types-for 'script'`.
//
// The browser behaviour is emulated without a DOM library: a fake
// `trustedTypes` factory issues branded objects, and the fake element's
// innerHTML setter throws for anything that is not one of them, as a browser
// does when that CSP directive is active.
import test from "node:test";
import assert from "node:assert/strict";

class FakeTrustedHTML {
  #html;
  constructor(html) {
    this.#html = html;
  }
  toString() {
    return this.#html;
  }
}

const createdPolicies = [];
globalThis.trustedTypes = {
  createPolicy(name, rules) {
    createdPolicies.push(name);
    return { createHTML: input => new FakeTrustedHTML(rules.createHTML(input)) };
  }
};

function enforcingElement(tagName) {
  let html = "";
  return {
    tagName,
    get innerHTML() {
      return html;
    },
    set innerHTML(value) {
      if (!(value instanceof FakeTrustedHTML)) {
        throw new TypeError("This document requires 'TrustedHTML' assignment.");
      }
      html = String(value);
    }
  };
}

const { createTrustedHtml, setSanitizerProvider, setTrustedHtml } = await import(
  "../../packages/runtime/dist/security/trusted-html.js"
);

test("setTrustedHtml writes the native TrustedHTML under require-trusted-types-for", () => {
  setSanitizerProvider({ sanitizeHtml: raw => raw.replace(/<script[\s\S]*?<\/script>/gi, "") });
  try {
    const value = createTrustedHtml("<b>ok</b><script>alert(1)</script>");
    assert.ok(value.nativeTrusted instanceof FakeTrustedHTML, "the policy produced a native value");
    assert.deepEqual(createdPolicies, ["mix-html#trusted"]);

    const el = enforcingElement("DIV");
    assert.doesNotThrow(() => setTrustedHtml(el, value));
    assert.equal(el.innerHTML, "<b>ok</b>");
  } finally {
    setSanitizerProvider(null);
  }
});

test("an element without Trusted Types enforcement receives the same sanitized HTML", () => {
  const plain = { tagName: "DIV", innerHTML: "" };
  setSanitizerProvider({ sanitizeHtml: raw => raw });
  try {
    const value = createTrustedHtml("<i>x</i>");
    setTrustedHtml(plain, value);
    assert.equal(String(plain.innerHTML), "<i>x</i>");
  } finally {
    setSanitizerProvider(null);
  }
});
