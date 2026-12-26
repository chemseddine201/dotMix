// The server renderer must apply the same URL and dynamic-tag policy as the client runtime (CP-2,
// CP-7). The client policy is the oracle: runtime isSafeUrl, URL_ATTRIBUTES, parseSrcsetCandidates
// and the dynamic tag-name check. No DOM library is needed.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../../packages/compiler-frontend/dist/index.js";
import { compileToSsr, SSR_RUNTIME_PREAMBLE } from "../../packages/compiler-ssr/dist/index.js";
import { URL_ATTRIBUTES } from "../../packages/runtime/dist/dom/attributes.js";
import { isSafeUrl, parseSrcsetCandidates } from "../../packages/runtime/dist/security/url-policy.js";

const { __escapeAttr } = new Function(`${SSR_RUNTIME_PREAMBLE}\nreturn { __escapeAttr };`)();

const URL_CORPUS = [
  "https://example.com/a?b=1#c", "http://x", "mailto:a@b.c", "tel:+123", "blob:https://x/1",
  "/rel", "./rel", "../rel", "?q", "#frag", "plain/path", "", "a/b:c", "a?b:c", "a#b:c",
  "javascript:alert(1)", "JaVaScRiPt:alert(1)", " java\tscript:alert(1)", "\u0000javascript:x",
  "vbscript:msgbox", "data:text/html,<script>alert(1)</script>", "data:text/html;base64,PHNjcmlwdD4=",
  "data:image/png;base64,iVBORw0KGgo=", "data:image/svg+xml,<svg onload=alert(1)>", "DATA:IMAGE/GIF,x",
  "file:///etc/passwd", "ftp://x", "ws://x", "chrome://settings", "about:blank", "intent://x",
  "data:", "data:image/png", "x-unknown:thing"
];

function renderTemplate(markup, props = {}) {
  const ast = parse(`${markup}\n`, { filename: "Parity.mix" });
  const { code } = compileToSsr(ast, undefined, { includeHydrationMarkers: false });
  const body = code
    .replace(/^import\s[^\n]*\n/gm, "")
    .replace(/export\s+(async\s+)?function/g, "$1function")
    .replace(/export\s+const\s+/g, "const ");
  return new Function(`${body}\nreturn { renderToString };`)().renderToString(props);
}

describe("SSR URL policy matches the client runtime (CP-7)", () => {
  it("every client URL attribute keeps a URL the client accepts and neutralizes one the client rejects", () => {
    const mismatches = [];
    for (const name of [...URL_ATTRIBUTES, "HREF"]) {
      for (const url of URL_CORPUS) {
        const out = __escapeAttr(name, url);
        const kept = out !== ` ${name}="about:blank"`;
        if (kept !== isSafeUrl(url)) mismatches.push(`${name}=${JSON.stringify(url)}: ssr ${kept ? "kept" : "blocked"}, client ${isSafeUrl(url) ? "accepts" : "rejects"}`);
      }
    }
    assert.deepEqual(mismatches, []);
  });

  it("srcset with any candidate the client rejects is not written; a safe srcset is written escaped", () => {
    const safe = "/a.png 1x, data:image/png;base64,AAAA 2x, https://x/b.png?w=1,2 300w";
    assert.doesNotThrow(() => parseSrcsetCandidates(safe));
    assert.equal(__escapeAttr("srcset", safe), ` srcset="${safe}"`);
    for (const bad of ["/a.png 1x, javascript:alert(1) 2x", "data:text/html,x 1x", " vbscript:x"]) {
      assert.throws(() => parseSrcsetCandidates(bad), "the client rejects it");
      assert.equal(__escapeAttr("srcset", bad), "", `ssr must drop srcset ${JSON.stringify(bad)}`);
    }
  });

  it("a rendered template neutralizes data:text/html in href and a javascript: poster", () => {
    const html = renderTemplate(`<div><a href={props.link}>x</a><video poster={props.poster}></video></div>`, {
      link: "data:text/html,<script>alert(1)</script>",
      poster: "javascript:alert(1)"
    });
    assert.equal(html, `<div><a href="about:blank">x</a><video poster="about:blank"></video></div>`);
  });
});

describe("SSR dynamic element tag names match the client check (CP-2)", () => {
  it("renders a valid dynamic tag", () => {
    assert.equal(renderTemplate(`<{~props.tag}>hi</{~props.tag}>`, { tag: "h2" }), "<h2>hi</h2>");
    assert.equal(renderTemplate(`<{~props.tag}>hi</{~props.tag}>`, { tag: "my-el" }), "<my-el>hi</my-el>");
    assert.equal(renderTemplate(`<{~props.tag}>hi</{~props.tag}>`, { tag: () => "section" }), "<section>hi</section>", "a getter is read once, as on the client");
  });

  it("refuses a tag name the client would refuse instead of writing it into the markup", () => {
    for (const tag of ["img src=x onerror=alert(1)", "script", "h1><script>alert(1)</script", "1h", "", "a b", 42, null]) {
      const valid = typeof tag === "string" && /^[a-zA-Z][a-zA-Z0-9-]*$/.test(tag);
      if (valid) continue;
      assert.throws(
        () => renderTemplate(`<{~props.tag}>hi</{~props.tag}>`, { tag }),
        (error) => error.code === "MIX_ERR_PARSE_SYNTAX" && /Invalid dynamic element tag name/.test(error.message),
        `tag ${JSON.stringify(tag)}`
      );
    }
  });
});
