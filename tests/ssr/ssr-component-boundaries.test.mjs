// Regressions for dotMix 0.7.2 SSR issues:
// - a child component received every prop of its parent (`{ ...props }`), so the
//   child's <slot> rendered the parent's children and parent props leaked into
//   the child's markup and island data-props;
// - non-function children were printed with String() instead of being escaped;
// - a dynamic tag could resolve to script/style/iframe and other dangerous tags.
// No DOM library is needed.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../../packages/compiler-frontend/dist/index.js";
import { analyze } from "../../packages/compiler-semantic/dist/index.js";
import { compileToSsr, SSR_RUNTIME_PREAMBLE } from "../../packages/compiler-ssr/dist/index.js";
import { BLOCKED_DYNAMIC_TAGS, isBlockedDynamicTag } from "../../packages/runtime/dist/security/dynamic-tag-policy.js";

function compileComponent(src, filename, deps = {}) {
  const ast = parse(src, { filename });
  const desc = analyze(ast, { filename, source: src });
  const ssr = compileToSsr(desc, undefined, { filename, source: src, includeHydrationMarkers: false });
  const code = ssr.code
    .replace(/^import\s+[\s\S]*?;\s*$/gm, "")
    .replace(/export function /g, "function ")
    .replace(/export const /g, "const ")
    .replace(/export default /g, "");
  return new Function(...Object.keys(deps), `${code}\nreturn renderToString;`)(...Object.values(deps));
}

const CHILD_SRC = `export default function Child(props: { label?: string }) {
  return (<section data-label={props.label}><slot>child fallback</slot></section>);
}
`;

const PARENT_SRC = `import Child from "./Child.tix";
export default function Parent(props: { secret?: string }) {
  return (<div><Child label="x" /><slot /></div>);
}
`;

function renderParent(props, { interactive }) {
  const renderChild = compileComponent(CHILD_SRC, "Child.tix");
  const Child = { renderToString: renderChild, __mixHydrationMeta: { isInteractive: interactive } };
  return compileComponent(PARENT_SRC, "Parent.tix", { Child })(props);
}

describe("SSR passes a child component only its own props", () => {
  it("a child slot renders its own fallback, not the parent's children", () => {
    const html = renderParent({ secret: "s3cret", children: () => "<p>parent kids</p>" }, { interactive: false });
    assert.equal(
      html,
      '<div><section data-label="x">child fallback</section><p>parent kids</p></div>'
    );
  });

  it("a parent prop never reaches the child's island data-props or markup", () => {
    const html = renderParent({ secret: "s3cret", children: () => "<p>parent kids</p>" }, { interactive: true });
    assert.ok(!html.includes("s3cret"), html);
    const match = html.match(/data-props="([^"]*)"/);
    assert.ok(match, "an island is emitted");
    const props = JSON.parse(match[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
    assert.deepEqual(props, { label: "x" });
    assert.ok(html.includes("<section data-label=\"x\">child fallback</section>"), html);
  });
});

describe("SSR escapes non-function children", () => {
  it("string children are HTML-escaped like {props.children} interpolation", () => {
    const html = renderParent(
      { children: '<script>alert(1)</script><img src=x onerror="alert(2)">' },
      { interactive: false }
    );
    assert.ok(!html.includes("<script>"), html);
    assert.ok(!html.includes("<img"), html);
    assert.ok(
      html.endsWith("&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=&quot;alert(2)&quot;&gt;</div>"),
      html
    );
  });

  it("number children are printed as text and null children print nothing", () => {
    assert.ok(renderParent({ children: 42 }, { interactive: false }).endsWith("42</div>"));
    assert.ok(renderParent({ children: null }, { interactive: false }).endsWith("</section></div>"));
  });
});

describe("dynamic tags cannot resolve to dangerous elements", () => {
  function renderDynamic(tag, src) {
    const ast = parse(`<{~props.tag} src={props.src}>hi</{~props.tag}>\n`, { filename: "Dyn.mix" });
    const { code } = compileToSsr(ast, undefined, { includeHydrationMarkers: false });
    const body = code
      .replace(/^import\s[^\n]*\n/gm, "")
      .replace(/export\s+(async\s+)?function/g, "$1function")
      .replace(/export\s+const\s+/g, "const ");
    return new Function(`${body}\nreturn { renderToString };`)().renderToString({ tag, src });
  }

  it("the SSR renderer refuses every blocked tag, in any letter case", () => {
    for (const tag of [...BLOCKED_DYNAMIC_TAGS, "SCRIPT", "IFrame"]) {
      assert.throws(
        () => renderDynamic(tag, "https://evil.example/x.js"),
        (error) => error.code === "MIX_ERR_PARSE_SYNTAX" && /is not allowed/.test(error.message),
        `tag ${tag}`
      );
    }
    assert.equal(renderDynamic("section", "/a.png"), '<section src="/a.png">hi</section>');
  });

  it("the server and client block exactly the same tag names", () => {
    const serverList = SSR_RUNTIME_PREAMBLE.match(/__SSR_BLOCKED_DYNAMIC_TAGS = new Set\((\[[^\]]*\])\)/);
    assert.ok(serverList, "the SSR preamble declares the blocked-tag list");
    assert.deepEqual(new Set(JSON.parse(serverList[1])), new Set(BLOCKED_DYNAMIC_TAGS));
    assert.equal(isBlockedDynamicTag("Script"), true);
    assert.equal(isBlockedDynamicTag("section"), false);
  });
});
