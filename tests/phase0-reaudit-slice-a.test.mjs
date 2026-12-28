// Phase 0 re-audit Slice A fixes: sanitizer optional peer / SSR parity,
// attribute drop-and-warn, island allowOrigins. See dotmix-phase0-reaudit.md.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import createDOMPurify from "dompurify";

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

function captureWarn(fn) {
  const warnings = [];
  const original = globalThis.console.warn;
  globalThis.console.warn = (...args) => warnings.push(args.join(" "));
  try {
    return { result: fn(), warnings };
  } finally {
    globalThis.console.warn = original;
  }
}

async function captureWarnAsync(fn) {
  const warnings = [];
  const original = globalThis.console.warn;
  globalThis.console.warn = (...args) => warnings.push(args.join(" "));
  try {
    return { result: await fn(), warnings };
  } finally {
    globalThis.console.warn = original;
  }
}

describe("Slice A sanitizer: optional peer, frozen allowlists, cache", () => {
  it("peer is optional, no static dompurify import breaks allowlist-only use", async () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(rootDir, "packages/sanitizer-dompurify/package.json"), "utf-8")
    );
    assert.equal(manifest.peerDependenciesMeta?.dompurify?.optional, true);
    assert.equal(manifest.sideEffects, false);
    const src = fs.readFileSync(
      path.join(rootDir, "packages/sanitizer-dompurify/src/sanitizer.ts"),
      "utf-8"
    );
    assert.equal(
      /^\s*import\s[^;]*from\s+"dompurify"/m.test(src),
      false,
      "no static dompurify import"
    );
    // Allowlist-only import works without touching a purifier.
    const { DEFAULT_ALLOWED_TAGS, DEFAULT_ALLOWED_ATTRS } = await import(
      "@dotmix/sanitizer-dompurify"
    );
    assert.ok(DEFAULT_ALLOWED_TAGS.has("p"));
    assert.ok(DEFAULT_ALLOWED_ATTRS.has("href"));
  });

  it("exported allowlist Sets are frozen and typos are fixed", async () => {
    const mod = await import("@dotmix/sanitizer-dompurify");
    for (const set of [
      mod.DEFAULT_ALLOWED_TAGS,
      mod.DEFAULT_ALLOWED_ATTRS,
      mod.DROP_SUBTREE_TAGS,
      mod.URL_ATTRS
    ]) {
      assert.throws(() => set.add("script"), TypeError);
      assert.throws(() => set.delete("p"), TypeError);
      assert.throws(() => set.clear(), TypeError);
    }
    assert.ok(mod.DEFAULT_ALLOWED_ATTRS.has("focusable"));
    assert.ok(mod.DEFAULT_ALLOWED_ATTRS.has("itemid"));
    assert.equal(mod.DEFAULT_ALLOWED_ATTRS.has(" focusable"), false);
    assert.equal(mod.DEFAULT_ALLOWED_ATTRS.has(" itemid"), false);
    assert.ok(mod.DROP_SUBTREE_TAGS.has("iframe"));
  });

  it("caches allowlist arrays at creation (same identity per call)", async () => {
    const win = setupDom();
    try {
      const { createDomPurifySanitizer } = await import("@dotmix/sanitizer-dompurify");
      const configs = [];
      const identity = {
        sanitize(dirty, config) {
          configs.push(config);
          return dirty;
        }
      };
      const sanitizer = createDomPurifySanitizer({
        dompurify: identity,
        allowedTags: ["video"]
      });
      sanitizer.sanitizeHtml("<p>a</p>");
      sanitizer.sanitizeHtml("<p>b</p>");
      assert.equal(configs.length, 2);
      assert.equal(configs[0].ALLOWED_TAGS, configs[1].ALLOWED_TAGS);
      assert.equal(configs[0].ALLOWED_ATTR, configs[1].ALLOWED_ATTR);
      assert.ok(configs[0].ALLOWED_TAGS.includes("video"));
    } finally {
      teardownDom(win);
    }
  });

  it("explicit purifier output still passes second-pass filtering + rel=noopener", async () => {
    const win = setupDom();
    try {
      const { createDomPurifySanitizer } = await import("@dotmix/sanitizer-dompurify");
      const identity = { sanitize: (dirty) => dirty };
      const sanitizer = createDomPurifySanitizer({ dompurify: identity });
      const out = sanitizer.sanitizeHtml(
        '<p onclick="alert(1)">hi</p><iframe src="https://evil.example"></iframe>' +
          '<a href="javascript:alert(2)" target="_blank">bad</a>' +
          '<a href="https://example.com" target="_blank" rel="nofollow">ok</a>'
      );
      assert.equal(out.includes("onclick"), false, out);
      assert.equal(out.includes("<iframe"), false, out);
      assert.equal(out.includes("javascript:"), false, out);
      assert.match(out, /rel="[^"]*noopener[^"]*"/, out);
      assert.match(out, /rel="[^"]*nofollow[^"]*noopener[^"]*noreferrer[^"]*"/, out);
    } finally {
      teardownDom(win);
    }
  });

  it("fails closed without a purifier / without any DOM for second pass", async () => {
    assert.equal(typeof globalThis.document, "undefined");
    const { createDomPurifySanitizer } = await import("@dotmix/sanitizer-dompurify");
    assert.throws(() => createDomPurifySanitizer().sanitizeHtml("<p>hi</p>"), /DOMPurify/i);
    // A string-only explicit purifier cannot be second-pass verified without
    // a document: fail closed instead of returning unverified output.
    const identity = { sanitize: (dirty) => dirty };
    assert.throws(
      () => createDomPurifySanitizer({ dompurify: identity }).sanitizeHtml("<p>hi</p>"),
      /DOMPurify|document|fail-closed/i
    );
  });

  it("SSR parity: same output with and without a global document", async () => {
    const fixture =
      '<p>ok</p><iframe src="https://evil.example"></iframe>' +
      '<object data="https://evil.example/x.swf"></object><embed src="https://evil.example/y">' +
      '<a href="ftp://example.com/f" target="_blank">ftp</a>' +
      '<a href="https://example.com" target="_blank">ok</a>' +
      '<span style="color: red; background-image: url(javascript:alert(1))">s</span>' +
      '<img src="\\\\evil.example/x.png">';
    const { createDomPurifySanitizer } = await import("@dotmix/sanitizer-dompurify");

    // SSR: explicit DOM-backed purifier, no global document.
    assert.equal(typeof globalThis.document, "undefined");
    const ssrWin = new Window({
      url: "https://example.com/",
      settings: {
        disableJavaScriptFileLoading: true,
        disableCSSFileLoading: true,
        navigation: { disableChildFrameNavigation: true }
      }
    });
    let ssrOut;
    try {
      const sanitizer = createDomPurifySanitizer({
        dompurify: createDOMPurify(ssrWin),
        allowedTags: ["iframe", "object", "embed"]
      });
      ssrOut = sanitizer.sanitizeHtml(fixture);
    } finally {
      ssrWin.close();
    }

    const win = setupDom();
    let domOut;
    try {
      const sanitizer = createDomPurifySanitizer({
        dompurify: createDOMPurify(win),
        allowedTags: ["iframe", "object", "embed"]
      });
      domOut = sanitizer.sanitizeHtml(fixture);
    } finally {
      teardownDom(win);
    }

    assert.equal(ssrOut, domOut);
    for (const forbidden of ["<iframe", "<object", "<embed", "ftp:", "javascript:", "evil.example/x.png"]) {
      assert.equal(ssrOut.toLowerCase().includes(forbidden), false, `${forbidden} in: ${ssrOut}`);
    }
    assert.match(ssrOut, /rel="[^"]*noopener[^"]*noreferrer[^"]*"/, ssrOut);
    assert.ok(ssrOut.includes("<p>ok</p>"), ssrOut);
  });
});

describe("Slice A attributes: drop-and-warn, never throw mid-spread", () => {
  it("drops forbidden/unsafe attributes with a warning instead of throwing", async () => {
    const win = setupDom();
    try {
      const { setAttribute } = await import("@dotmix/runtime");
      const el = globalThis.document.createElement("div");
      const cases = [
        ["onclick", "alert(1)"],
        ["onerror", "alert(1)"],
        ["ONCLICK", "alert(1)"],
        ["onanimationend", "alert(1)"],
        ["srcdoc", "<script>alert(1)</script>"],
        ["href", "javascript:alert(1)"],
        ["cite", "ftp://example.com/source"],
        // Policy decision: data:application/pdf stays blocked (only
        // data:image/* is allowed); it is dropped+warned, not thrown.
        ["data", "data:application/pdf;base64,JVBERi0="],
        ["classid", "javascript:alert(1)"],
        ["pluginspage", "javascript:alert(1)"],
        ["pluginurl", "javascript:alert(1)"]
      ];
      for (const [name, value] of cases) {
        const { warnings } = captureWarn(() => setAttribute(el, name, value));
        assert.equal(el.getAttribute(name.toLowerCase()), null, name);
        assert.ok(warnings.length >= 1, `${name} must warn`);
      }
      // Safe values for the new URL attributes still set.
      setAttribute(el, "classid", "https://example.com/clsid");
      assert.equal(el.getAttribute("classid"), "https://example.com/clsid");
      // Removal stays silent and possible.
      el.setAttribute("onclick", "legacy()");
      const { warnings } = captureWarn(() => setAttribute(el, "onclick", null));
      assert.equal(el.getAttribute("onclick"), null);
      assert.equal(warnings.length, 0);
    } finally {
      teardownDom(win);
    }
  });

  it("allows once/online/onboarding, blocks real event handlers", async () => {
    const win = setupDom();
    try {
      const { setAttribute, isForbiddenAttribute } = await import("@dotmix/runtime");
      const el = globalThis.document.createElement("div");
      for (const name of ["once", "online", "onboarding", "on-custom", "data-onclick"]) {
        assert.equal(isForbiddenAttribute(name), false, name);
        setAttribute(el, name, "yes");
        assert.equal(el.getAttribute(name), "yes", name);
      }
      for (const name of ["onclick", "onClick", "onmouseover", "onload", "srcdoc", "SRCDOC"]) {
        assert.equal(isForbiddenAttribute(name), true, name);
      }
    } finally {
      teardownDom(win);
    }
  });

  it("spread completes past a forbidden attr and stale removal still runs", async () => {
    const win = setupDom();
    try {
      const { __mixSpreadAttrs, createRoot, signal } = await import("@dotmix/runtime");
      const el = globalThis.document.createElement("div");
      const attrs = signal({ title: "t", onclick: "alert(1)", "data-x": "1" });
      let dispose;
      const { warnings } = captureWarn(() => {
        createRoot((d) => {
          dispose = d;
          __mixSpreadAttrs(el, () => attrs());
        });
      });
      assert.equal(el.getAttribute("title"), "t");
      assert.equal(el.getAttribute("data-x"), "1");
      assert.equal(el.getAttribute("onclick"), null);
      assert.ok(warnings.length >= 1, "spread drop must warn");
      // Update: data-x disappears (stale removal), title changes, onclick stays dropped.
      captureWarn(() => attrs.set({ title: "t2", onclick: "alert(2)" }));
      assert.equal(el.getAttribute("title"), "t2");
      assert.equal(el.getAttribute("data-x"), null);
      assert.equal(el.getAttribute("onclick"), null);
      dispose();
    } finally {
      teardownDom(win);
    }
  });

  it("blocks backslash and protocol-relative URLs", async () => {
    const { isSafeUrl } = await import("@dotmix/runtime");
    for (const bad of [
      "\\\\evil.example/x",
      "//evil.example/x",
      "/\\evil.example/x",
      "\\/evil.example/x",
      "  //evil.example/x",
      "/ /evil.example/x"
    ]) {
      assert.equal(isSafeUrl(bad), false, JSON.stringify(bad));
    }
    for (const good of ["/local/path", "./rel", "../rel", "https://cdn.example/x", "plain/path"]) {
      assert.equal(isSafeUrl(good), true, good);
    }
    const win = setupDom();
    try {
      const { setAttribute } = await import("@dotmix/runtime");
      const el = globalThis.document.createElement("a");
      const { warnings } = captureWarn(() => setAttribute(el, "href", "\\\\evil.example/x"));
      assert.equal(el.getAttribute("href"), null);
      assert.ok(warnings.length >= 1);
    } finally {
      teardownDom(win);
    }
  });

  it("URL_ATTRIBUTES is frozen and covers classid/pluginspage/pluginurl", async () => {
    const { URL_ATTRIBUTES } = await import("@dotmix/runtime");
    for (const name of ["href", "classid", "pluginspage", "pluginurl"]) {
      assert.ok(URL_ATTRIBUTES.has(name), name);
    }
    assert.throws(() => URL_ATTRIBUTES.delete("href"), TypeError);
    assert.throws(() => URL_ATTRIBUTES.add("x"), TypeError);
    assert.throws(() => URL_ATTRIBUTES.clear(), TypeError);
    assert.ok(URL_ATTRIBUTES.has("href"));
  });

  it("unsafe style declaration / srcset dropped without aborting siblings", async () => {
    const win = setupDom();
    try {
      const { setAttribute } = await import("@dotmix/runtime");
      const el = globalThis.document.createElement("div");
      const { warnings } = captureWarn(() => {
        setAttribute(el, "style", "color: red; background-image: url(javascript:alert(1))");
        setAttribute(el, "srcset", "javascript:alert(1) 1x");
        setAttribute(el, "title", "after");
      });
      assert.match(el.getAttribute("style") ?? "", /color:\s*red/);
      assert.equal((el.getAttribute("style") ?? "").includes("javascript:"), false);
      assert.equal(el.getAttribute("srcset"), null);
      assert.equal(el.getAttribute("title"), "after");
      assert.ok(warnings.length >= 2, warnings.join(" | "));
    } finally {
      teardownDom(win);
    }
  });
});

describe("Slice A islands: allowOrigins, warning, original specifier", () => {
  it("CDN island blocked+warned by default, allowed with allowOrigins", async () => {
    const win = setupDom("https://example.com/app/page");
    try {
      const { hydrateIslands } = await import("@dotmix/runtime");
      globalThis.document.body.innerHTML =
        '<mix-island data-island-module="https://cdn.example.com/island.js" ' +
        'data-component="default" data-hydrate="load"></mix-island>';
      const loaded = [];
      const loader = async (specifier) => {
        loaded.push(specifier);
        return null;
      };
      const blocked = await captureWarnAsync(() =>
        hydrateIslands(globalThis.document, { loader })
      );
      assert.deepEqual(loaded, []);
      assert.ok(blocked.warnings.length >= 1, "rejection must warn");
      assert.match(blocked.warnings.join(" "), /cdn\.example\.com/);

      await hydrateIslands(globalThis.document, {
        loader,
        allowOrigins: ["https://cdn.example.com"]
      });
      // Custom loader receives the original specifier, not the resolved URL.
      assert.deepEqual(loaded, ["https://cdn.example.com/island.js"]);
    } finally {
      teardownDom(win);
    }
  });

  it("custom loader receives original relative specifier", async () => {
    const win = setupDom("https://example.com/app/page");
    try {
      const { hydrateIslands } = await import("@dotmix/runtime");
      globalThis.document.body.innerHTML =
        '<mix-island data-island-module="./island.js" ' +
        'data-component="default" data-hydrate="load"></mix-island>';
      const loaded = [];
      await hydrateIslands(globalThis.document, {
        loader: async (specifier) => {
          loaded.push(specifier);
          return null;
        }
      });
      assert.deepEqual(loaded, ["./island.js"]);
    } finally {
      teardownDom(win);
    }
  });

  it("no location origin: no tautological fallback, relative/allowlisted only", async () => {
    assert.equal(typeof globalThis.location, "undefined");
    const { resolveIslandModuleUrl } = await import("@dotmix/runtime");
    // Absolute URL whose origin only matches its own base must not pass.
    assert.equal(
      resolveIslandModuleUrl("https://evil.example/x.js", "https://evil.example/app/"),
      null
    );
    assert.equal(resolveIslandModuleUrl("//evil.example/x.js", "https://example.com/app/"), null);
    // Relative specifiers resolve against the supplied base.
    assert.equal(
      resolveIslandModuleUrl("./x.js", "https://example.com/app/"),
      "https://example.com/app/x.js"
    );
    // Explicitly allowlisted origin passes without a location origin.
    assert.equal(
      resolveIslandModuleUrl("https://cdn.example.com/x.js", "https://example.com/app/", undefined, [
        "https://cdn.example.com"
      ]),
      "https://cdn.example.com/x.js"
    );
    // Non-http(s) stays blocked even when allowlisted by mistake.
    assert.equal(
      resolveIslandModuleUrl("data:text/javascript,export default 1", "https://example.com/", undefined, [
        "https://cdn.example.com"
      ]),
      null
    );
  });
});
