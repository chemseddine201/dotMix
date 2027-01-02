// Gaps found in the 0.7.3 pre-release review: dynamic tags that change
// parsing or load documents, sanitizer lists that lagged behind the runtime,
// and server-rendered <Picture> markup that skipped the style and srcset
// policies. No DOM library is needed.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { BLOCKED_DYNAMIC_TAGS } from "../../packages/runtime/dist/security/dynamic-tag-policy.js";
import { URL_ATTRIBUTES } from "../../packages/runtime/dist/dom/attributes.js";
import { DROP_SUBTREE_TAGS, URL_ATTRS } from "../../packages/sanitizer-dompurify/dist/allowlists.js";
import { Picture, setImageManifest } from "../../packages/image/dist/index.js";

describe("tag and URL allowlists", () => {
  it("dynamic tags refuse parser-changing and document-loading elements", () => {
    for (const tag of ["plaintext", "xmp", "noembed", "noframes", "portal", "fencedframe"]) {
      assert.ok(BLOCKED_DYNAMIC_TAGS.has(tag), tag);
    }
  });

  it("the sanitizer drops the same dangerous subtrees and checks every runtime URL attribute", () => {
    for (const tag of ["plaintext", "math", "portal", "fencedframe"]) {
      assert.ok(DROP_SUBTREE_TAGS.has(tag), tag);
    }
    const missing = [...URL_ATTRIBUTES].filter((name) => !URL_ATTRS.has(name));
    assert.deepEqual(missing, [], "every URL attribute the runtime validates is also validated by the sanitizer");
  });
});

describe("server-rendered <Picture> applies the style and srcset policies", () => {
  it("drops an unsafe style declaration and keeps the safe ones", () => {
    const html = Picture({
      src: "/a.png",
      alt: "a",
      width: 10,
      height: 10,
      style: "color: red; background-image: url(javascript:alert(1)); width: 2px"
    });
    assert.equal(typeof html, "string");
    assert.ok(!html.includes("javascript:"), html);
    assert.match(html, /style="color:red;width:2px"/);
  });

  it("drops a placeholder's unsafe style", () => {
    const html = Picture({ src: "/a.png", alt: "a", width: 10, height: 10, placeholder: true, style: "behavior: url(x.htc)" });
    assert.ok(!html.includes("behavior"), html);
    assert.ok(!html.includes("style="), html);
  });

  it("does not write a <source> whose srcset the client would reject", () => {
    setImageManifest({
      "/b.png": {
        fallbackSrc: "/b.png",
        sources: [
          { type: "image/avif", format: "avif", srcset: "/b.avif 1x, javascript:alert(1) 2x" },
          { type: "image/webp", format: "webp", srcset: "/b.webp 1x" }
        ]
      }
    });
    try {
      const html = Picture({ src: "/b.png", alt: "b", width: 10, height: 10 });
      assert.ok(!html.includes("javascript:"), html);
      assert.ok(!html.includes("image/avif"), html);
      assert.ok(html.includes('srcset="/b.webp 1x"'), html);
    } finally {
      setImageManifest({});
    }
  });
});
