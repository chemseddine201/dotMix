// Phase 0 slice A security: audit #1 (sanitizer fail-closed / DOMPurify peer),
// #5 (runtime attribute blocklist), #6 (island module URL same-origin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function setupDom(url = "https://example.com/app/") {
  const win = new Window({
    url,
    settings: {
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
      navigation: { disableChildFrameNavigation: true }
    }
  });
  globalThis.window = win;
  globalThis.document = win.document;
  globalThis.HTMLElement = win.HTMLElement;
  globalThis.Element = win.Element;
  globalThis.Node = win.Node;
  globalThis.location = win.location;
  return win;
}

function teardownDom(win) {
  delete globalThis.window;
  delete globalThis.document;
  delete globalThis.HTMLElement;
  delete globalThis.Element;
  delete globalThis.Node;
  delete globalThis.location;
  win.close();
}

describe("Phase0 #1 sanitizer fails closed without DOMPurify/DOM", () => {
  it("throws instead of regex-stripping when no DOM window is available", async () => {
    assert.equal(typeof globalThis.document, "undefined", "test must start without a DOM");
    const { createDomPurifySanitizer } = await import("@dotmix/sanitizer-dompurify");
    const sanitizer = createDomPurifySanitizer();
    assert.throws(
      () => sanitizer.sanitizeHtml('<p>hi</p><img src="x" onerror="alert(1)">'),
      /DOMPurify/i
    );
    assert.throws(() => sanitizer.sanitizeHtml("<p>plain</p>"), /DOMPurify/i);
  });

  it("does not trust a globalThis.DOMPurify lookalike", async () => {
    const { createDomPurifySanitizer } = await import("@dotmix/sanitizer-dompurify");
    globalThis.DOMPurify = { sanitize: () => "PWNED" };
    try {
      assert.throws(
        () => createDomPurifySanitizer().sanitizeHtml("<p>hi</p>"),
        /DOMPurify/i
      );
    } finally {
      delete globalThis.DOMPurify;
    }
  });

  it("throws on an explicitly invalid purifier instead of falling back", async () => {
    const { createDomPurifySanitizer } = await import("@dotmix/sanitizer-dompurify");
    assert.throws(
      () => createDomPurifySanitizer({ dompurify: {} }).sanitizeHtml("<p>hi</p>"),
      /DOMPurify|purifier/i
    );
    assert.throws(
      () =>
        createDomPurifySanitizer({
          dompurify: {
            sanitize() {
              throw new Error("boom");
            }
          }
        }).sanitizeHtml("<p>hi</p>"),
      /boom/
    );
  });

  it("lazily resolves the optional dompurify peer and contains no regex fallback", () => {
    const src = fs.readFileSync(
      path.join(rootDir, "packages/sanitizer-dompurify/src/sanitizer.ts"),
      "utf-8"
    );
    assert.equal(
      /^\s*import\s[^;]*from\s+"dompurify"/m.test(src),
      false,
      "no static dompurify import: allowlist-only/explicit-instance import must not break"
    );
    assert.equal(src.includes("globalThis.DOMPurify"), false);
    assert.equal(/replace\(\s*\/<\(script/.test(src), false, "regex fallback must be gone");
    const manifest = JSON.parse(
      fs.readFileSync(path.join(rootDir, "packages/sanitizer-dompurify/package.json"), "utf-8")
    );
    assert.ok(manifest.peerDependencies?.dompurify, "dompurify stays a peer dependency");
    assert.equal(
      manifest.peerDependenciesMeta?.dompurify?.optional,
      true,
      "dompurify peer must be optional"
    );
  });

  it("sanitizes active content with a real DOM (DOMPurify + allowlist tree)", async () => {
    const win = setupDom();
    try {
      const { createDomPurifySanitizer } = await import("@dotmix/sanitizer-dompurify");
      const sanitizer = createDomPurifySanitizer();
      const out = sanitizer.sanitizeHtml(
        '<p>ok <a href="https://example.com/docs">docs</a></p>' +
          '<details open ontoggle="alert(1)"><summary>s</summary></details>' +
          '<iframe srcdoc="<script>alert(2)</script>"></iframe>' +
          '<math><annotation-xml encoding="text/html"><script>alert(3)</script></annotation-xml></math>' +
          '<svg><a xlink:href="javascript:alert(4)"><text>x</text></a></svg>' +
          '<a href="java&#115;cript:alert(5)">bad</a>' +
          '<img src="https://example.com/a.png" onerror="alert(6)">'
      );
      assert.ok(out.includes("<p>ok"), out);
      assert.ok(out.includes('href="https://example.com/docs"'), out);
      for (const forbidden of [
        "ontoggle",
        "srcdoc",
        "<iframe",
        "<script",
        "javascript:",
        "onerror",
        "alert("
      ]) {
        assert.equal(out.toLowerCase().includes(forbidden), false, `${forbidden} in: ${out}`);
      }
    } finally {
      teardownDom(win);
    }
  });
});

describe("Phase0 #5 runtime setAttribute blocklist", () => {
  it("drops inline event handlers and srcdoc in any case with a warning, allows removal", async () => {
    const win = setupDom();
    const warnings = [];
    const originalWarn = globalThis.console.warn;
    globalThis.console.warn = (...args) => warnings.push(args.join(" "));
    try {
      const { setAttribute } = await import("@dotmix/runtime");
      const el = globalThis.document.createElement("div");
      for (const name of ["onclick", "onerror", "ONCLICK", "OnMouseOver", "srcdoc", "SRCDOC"]) {
        setAttribute(el, name, "alert(1)");
        assert.equal(el.getAttribute(name.toLowerCase()), null, name);
      }
      assert.equal(warnings.length, 6, "each drop warns, none throws");
      // Removal (null/false) stays possible so reactive spreads can clean up.
      el.setAttribute("onclick", "legacy()");
      setAttribute(el, "onclick", null);
      assert.equal(el.getAttribute("onclick"), null);
      setAttribute(el, "srcdoc", false);
      assert.equal(el.getAttribute("srcdoc"), null);
    } finally {
      globalThis.console.warn = originalWarn;
      teardownDom(win);
    }
  });

  it("validates every URL attribute, including case variants and srcset/style", async () => {
    const win = setupDom();
    const warnings = [];
    const originalWarn = globalThis.console.warn;
    globalThis.console.warn = (...args) => warnings.push(args.join(" "));
    try {
      const { setAttribute } = await import("@dotmix/runtime");
      const el = globalThis.document.createElement("div");
      const urlAttrs = [
        "href", "HREF", "src", "action", "formaction", "xlink:href", "poster",
        "cite", "data", "background", "longdesc", "manifest", "code", "codebase",
        "classid", "pluginspage", "pluginurl",
        "dynsrc", "lowsrc", "usemap", "profile", "icon", "archive", "ping"
      ];
      for (const name of urlAttrs) {
        setAttribute(el, name, "javascript:alert(1)");
        assert.equal(el.getAttribute(name.toLowerCase()), null, name);
        setAttribute(el, name, "data:text/html,<script>alert(1)</script>");
        assert.equal(el.getAttribute(name.toLowerCase()), null, name);
      }
      setAttribute(el, "ping", "https://example.com/ok javascript:alert(1)");
      assert.equal(el.getAttribute("ping"), null);
      setAttribute(el, "SRCSET", "javascript:alert(1) 1x");
      assert.equal(el.getAttribute("srcset"), null);
      setAttribute(el, "imagesrcset", "javascript:alert(1) 1x");
      assert.equal(el.getAttribute("imagesrcset"), null);
      setAttribute(el, "STYLE", "background-image: url(javascript:alert(1))");
      assert.equal((el.getAttribute("style") ?? "").includes("javascript:"), false);
      assert.ok(warnings.length >= urlAttrs.length * 2, "each unsafe drop warns");
      // Safe values still set.
      setAttribute(el, "cite", "https://example.com/source");
      assert.equal(el.getAttribute("cite"), "https://example.com/source");
      setAttribute(el, "ping", "https://example.com/a https://example.com/b");
      assert.equal(el.getAttribute("ping"), "https://example.com/a https://example.com/b");
      setAttribute(el, "href", "/local/path");
      assert.equal(el.getAttribute("href"), "/local/path");
    } finally {
      globalThis.console.warn = originalWarn;
      teardownDom(win);
    }
  });
});

describe("Phase0 #6 island module URL validation", () => {
  it("loads only same-origin http(s) module URLs", async () => {
    const win = setupDom("https://example.com/app/page");
    try {
      const { hydrateIslands } = await import("@dotmix/runtime");
      const blocked = [
        "https://evil.example/x.js",
        "//evil.example/x.js",
        "https://example.com@evil.example/x.js",
        "http://example.com/x.js",
        "javascript:alert(1)",
        "java\tscript:alert(1)",
        "data:text/javascript,export default 1",
        "blob:https://example.com/1234",
        "file:///etc/passwd",
        "vbscript:msgbox",
        "/\\evil.example/x.js",
        "\\\\evil.example\\x.js",
        "  https://evil.example/x.js"
      ];
      const allowed = [
        "/assets/island.js",
        "./island.js",
        "../island.js",
        "assets/island.js",
        "https://example.com/assets/island.js",
        "//example.com/assets/island.js"
      ];
      const loaded = [];
      const warnings = [];
      const originalWarn = globalThis.console.warn;
      globalThis.console.warn = (...args) => warnings.push(args.join(" "));
      const loader = async (moduleUrl) => {
        loaded.push(moduleUrl);
        return null;
      };
      try {
        for (const moduleUrl of [...blocked, ...allowed]) {
          globalThis.document.body.innerHTML =
            `<mix-island data-island-module="${moduleUrl.replace(/"/g, "&quot;")}" ` +
            `data-component="default" data-hydrate="load"></mix-island>`;
          await hydrateIslands(globalThis.document, { loader });
        }
      } finally {
        globalThis.console.warn = originalWarn;
      }
      // Custom loaders receive the original specifier as written in markup.
      assert.deepEqual(loaded, allowed);
      assert.equal(warnings.length, blocked.length, "each rejection warns");
    } finally {
      teardownDom(win);
    }
  });
});
