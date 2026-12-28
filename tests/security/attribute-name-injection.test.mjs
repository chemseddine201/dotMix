// H1 (audit 0.6.0): an attribute NAME that reaches the renderer from data (a `{...spread}` key, a head
// tag's attribute object) must never break out of the tag. HTML allows no whitespace, control
// characters, quotes, `<`, `>`, `/`, `=` or a backtick in an attribute name; such a name is dropped by
// the server renderer and dropped with a warning by the client runtime, never written. No DOM library
// is needed: the runtime half uses a minimal element that throws like the DOM does on a bad name.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../../packages/compiler-frontend/dist/index.js";
import { compileToSsr, SSR_RUNTIME_PREAMBLE } from "../../packages/compiler-ssr/dist/index.js";
import { setAttribute } from "../../packages/runtime/dist/dom/attributes.js";

const { __escapeAttr } = new Function(`${SSR_RUNTIME_PREAMBLE}\nreturn { __escapeAttr };`)();

const HOSTILE_NAMES = [
  "x onmouseover=alert(1) y",
  "\"><img src=x onerror=alert(1)>",
  "a'b",
  "a\"b",
  "a>b",
  "a<b",
  "a/b",
  "a=b",
  "a`b",
  "a\tb",
  "a\nb",
  "a\u0000b",
  "a\u007fb",
  " leading",
  "trailing ",
  ""
];
const VALID_NAMES = ["data-x", "aria-label", "viewBox", "xlink:href", "title", "data-ünïcode", "x.y", "_x", "@click"];

function renderTemplate(markup, props = {}) {
  const ast = parse(`${markup}\n`, { filename: "AttrName.mix" });
  const { code } = compileToSsr(ast, undefined, { includeHydrationMarkers: false });
  const body = code
    .replace(/^import\s[^\n]*\n/gm, "")
    .replace(/export\s+(async\s+)?function/g, "$1function")
    .replace(/export\s+const\s+/g, "const ");
  return new Function(`${body}\nreturn { renderToString };`)().renderToString(props);
}

class StrictElement {
  constructor() {
    this.attributes = new Map();
  }
  setAttribute(name, value) {
    // DOM setAttribute throws InvalidCharacterError for a name that is not an XML Name.
    if (!/^[A-Za-z_:\u00C0-\uFFFF][A-Za-z0-9_:.\-\u00B7\u00C0-\uFFFF]*$/.test(name)) {
      throw Object.assign(new Error(`InvalidCharacterError: ${JSON.stringify(name)}`), { name: "InvalidCharacterError" });
    }
    this.attributes.set(name, String(value));
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }
}

function captureWarnings(fn) {
  const warnings = [];
  const original = globalThis.console.warn;
  globalThis.console.warn = (...args) => warnings.push(args.join(" "));
  try {
    fn();
  } finally {
    globalThis.console.warn = original;
  }
  return warnings;
}

describe("SSR drops attribute names that are not valid HTML attribute names (H1)", () => {
  it("__escapeAttr writes nothing for a hostile name", () => {
    for (const name of HOSTILE_NAMES) {
      assert.equal(__escapeAttr(name, "v"), "", `name ${JSON.stringify(name)}`);
      assert.equal(__escapeAttr(name, true), "", `boolean name ${JSON.stringify(name)}`);
    }
  });

  it("__escapeAttr still writes valid names, escaped", () => {
    for (const name of VALID_NAMES) {
      assert.equal(__escapeAttr(name, "a\"b"), ` ${name}="a&quot;b"`, name);
    }
  });

  it("a spread object with hostile keys cannot inject markup into a rendered element", () => {
    const attrs = {};
    for (const name of HOSTILE_NAMES) attrs[name] = "v";
    attrs["data-ok"] = "1";
    const html = renderTemplate(`<div {...props.attrs}>x</div>`, { attrs });
    assert.equal(html, `<div data-ok="1">x</div>`);
  });
});

describe("runtime setAttribute drops invalid attribute names with a warning (H1 parity)", () => {
  it("a hostile name is dropped and warned, and the spread of valid names continues", () => {
    const el = new StrictElement();
    for (const name of HOSTILE_NAMES) {
      const warnings = captureWarnings(() => assert.doesNotThrow(() => setAttribute(el, name, "v"), JSON.stringify(name)));
      assert.equal(warnings.length, 1, `exactly one warning for ${JSON.stringify(name)}`);
      assert.match(warnings[0], /^\[MIX_SEC_HTML_CONTEXT\] Dropped attribute/);
    }
    assert.equal(el.attributes.size, 0);
    for (const name of ["data-x", "aria-label", "viewBox", "title"]) setAttribute(el, name, "ok");
    assert.equal(el.getAttribute("viewBox"), "ok");
    assert.equal(el.attributes.size, 4);
  });

  it("removing an invalid name is silent and does not throw", () => {
    const el = new StrictElement();
    const warnings = captureWarnings(() => setAttribute(el, "a b", null));
    assert.equal(warnings.length, 0);
  });
});
