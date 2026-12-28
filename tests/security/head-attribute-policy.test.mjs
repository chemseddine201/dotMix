/* global document */
// H3 (found while fixing H1/H2): head attributes (useHead meta/link/htmlAttrs/bodyAttrs, the <head>
// directive, the SSR and static-site collectors) were written without the attribute policy that
// every other element gets. A data-driven key such as `"><script>…` or an `onload` handler reached
// the server HTML and the live <head>. Every head writer now drops a name that isForbiddenAttribute
// rejects: invalid HTML names, event handlers and srcdoc. No DOM library is needed: the client half
// uses a minimal document that throws on an invalid name like the DOM does.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  createUniversalHeadCollector,
  runWithHeadCollector,
  useHead,
  __mixCreateHeadCollector,
  __mixHead,
  createRoot
} from "../../packages/runtime/dist/index.js";
import { createSsrHeadCollector } from "../../packages/server-node/dist/directives/head-stacks.js";
import { assembleStaticHtmlPage } from "../../packages/cli/dist/static-html.js";

const HOSTILE = {
  "\"><script>alert(1)</script>": "x",
  "a b": "x",
  onload: "alert(1)",
  onerror: "alert(1)",
  oncommand: "alert(1)",
  srcdoc: "<script>alert(1)</script>"
};
const SAFE_META = { name: "description", content: "ok" };
const SAFE_LINK = { rel: "canonical", href: "https://example.com/" };

function assertNoInjection(html, label) {
  assert.equal(html.includes("<script>alert"), false, `${label}: injected tag`);
  assert.equal(/\son[a-z]+=/i.test(html), false, `${label}: event handler attribute`);
  assert.equal(html.includes("srcdoc"), false, `${label}: srcdoc`);
  assert.equal(html.includes("a b="), false, `${label}: invalid name`);
}

describe("server head collectors drop forbidden attribute names (H3)", () => {
  it("useHead through the universal collector", () => {
    const collector = createUniversalHeadCollector();
    runWithHeadCollector(collector, () => {
      useHead({
        meta: [{ ...SAFE_META, ...HOSTILE }],
        link: [{ ...SAFE_LINK, ...HOSTILE }],
        htmlAttrs: { lang: "en", ...HOSTILE },
        bodyAttrs: { class: "page", ...HOSTILE }
      });
    });
    const html = collector.renderToHeadHtml();
    assertNoInjection(html, "universal");
    assert.ok(html.includes('name="description" content="ok"'));
    assert.ok(html.includes('href="https://example.com/"'));
    assert.deepEqual(collector.getHtmlAttrs(), { lang: "en" });
    assert.deepEqual(collector.getBodyAttrs(), { class: "page" });
  });

  for (const [label, create] of [
    ["runtime <head> directive collector", __mixCreateHeadCollector],
    ["server-node collector", createSsrHeadCollector]
  ]) {
    it(label, () => {
      const collector = create();
      collector.addMeta({ ...SAFE_META, ...HOSTILE });
      collector.addLink({ ...SAFE_LINK, ...HOSTILE });
      const html = collector.renderToHeadHtml();
      assertNoInjection(html, label);
      assert.ok(html.includes('content="ok"'), label);
      assert.ok(html.includes('href="https://example.com/"'), label);
    });
  }

  it("the static page assembler writes no forbidden html/body attribute and survives regex characters in a name", () => {
    const collector = createUniversalHeadCollector();
    const forged = {
      ...collector,
      renderToHeadHtml: () => "",
      getHtmlAttrs: () => ({ lang: "en", "x(": "1", ...HOSTILE }),
      getBodyAttrs: () => ({ class: "c", "data-a.b": "2", ...HOSTILE })
    };
    const html = assembleStaticHtmlPage({
      sourceIndexHtml: "<!doctype html><html><head></head><body><div id=\"app\"></div></body></html>",
      mountId: "app",
      bodyHtml: "",
      headCollector: forged,
      basePath: "/",
      stylesheetFile: undefined,
      mode: "zero-js",
      importMapEntries: {},
      modulePreloadUrls: [],
      entryModuleUrl: undefined
    });
    assertNoInjection(html, "static page");
    assert.ok(html.includes('<html lang="en" x(="1"'), html);
    assert.ok(html.includes('class="c" data-a.b="2"'), html);
  });
});

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
    this.childNodes = [];
    this.textContent = "";
    this._attrs = [];
  }
  get attributes() {
    return this._attrs;
  }
  getAttribute(name) {
    const found = this._attrs.find((a) => a.name === name.toLowerCase());
    return found ? found.value : null;
  }
  setAttribute(name, value) {
    if (!/^[A-Za-z_:][A-Za-z0-9_:.-]*$/.test(name)) {
      throw Object.assign(new Error(`InvalidCharacterError: ${JSON.stringify(name)}`), { name: "InvalidCharacterError" });
    }
    const lower = name.toLowerCase();
    const found = this._attrs.find((a) => a.name === lower);
    if (found) found.value = String(value);
    else this._attrs.push({ name: lower, value: String(value) });
  }
  removeAttribute(name) {
    this._attrs = this._attrs.filter((a) => a.name !== name.toLowerCase());
  }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    this.childNodes.push(child);
    child.parentNode = this;
    return child;
  }
  removeChild(child) {
    this.childNodes = this.childNodes.filter((c) => c !== child);
    child.parentNode = null;
    return child;
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  getElementsByTagName(tag) {
    return this.childNodes.filter((c) => c.tagName === tag.toUpperCase());
  }
}

function withFakeDocument(fn) {
  const doc = { title: "" };
  doc.createElement = (tag) => new FakeElement(tag, doc);
  doc.documentElement = new FakeElement("html", doc);
  doc.head = new FakeElement("head", doc);
  doc.body = new FakeElement("body", doc);
  const previous = globalThis.document;
  globalThis.document = doc;
  try {
    return fn(doc);
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
}

function attrNames(el) {
  return el.attributes.map((a) => a.name).sort();
}

describe("client head writers drop forbidden attribute names (H3)", () => {
  it("useHead in the browser writes only safe names to meta, link, html and body", () => {
    withFakeDocument((doc) => {
      createRoot((dispose) => {
        assert.doesNotThrow(() =>
          useHead({
            meta: [{ ...SAFE_META, ...HOSTILE }],
            link: [{ ...SAFE_LINK, ...HOSTILE }],
            htmlAttrs: { lang: "en", ...HOSTILE },
            bodyAttrs: { class: "page", ...HOSTILE }
          })
        );
        const meta = doc.head.getElementsByTagName("meta")[0];
        const link = doc.head.getElementsByTagName("link")[0];
        assert.deepEqual(attrNames(meta), ["content", "data-mix-head", "name"]);
        assert.deepEqual(attrNames(link), ["data-mix-head", "href", "rel"]);
        assert.deepEqual(attrNames(doc.documentElement), ["lang"]);
        assert.deepEqual(attrNames(doc.body), ["class"]);
        dispose();
      });
    });
  });

  it("the <head> directive writes only safe names", () => {
    withFakeDocument((doc) => {
      createRoot((dispose) => {
        assert.doesNotThrow(() =>
          __mixHead([
            { kind: "meta", attrs: () => ({ ...SAFE_META, ...HOSTILE }) },
            { kind: "link", attrs: () => ({ ...SAFE_LINK, ...HOSTILE }) }
          ])
        );
        const meta = doc.head.getElementsByTagName("meta")[0];
        const link = doc.head.getElementsByTagName("link")[0];
        assert.ok(meta && link, "both tags are written");
        assert.deepEqual(attrNames(meta).filter((n) => n !== "data-mix-head"), ["content", "name"]);
        assert.deepEqual(attrNames(link).filter((n) => n !== "data-mix-head"), ["href", "rel"]);
        dispose();
      });
    });
  });
});
