/* global document */
// Regression for dotMix 0.7.2 (#2): the SSR compiler spread every parent prop
// into each child component, so a child's <slot> rendered the parent's
// children on the server but its own fallback on the client. Server and
// client must now render the same markup.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { parse } from "../../node_modules/@dotmix/compiler-frontend/dist/index.js";
import { analyze } from "../../node_modules/@dotmix/compiler-semantic/dist/index.js";
import { generate } from "../../node_modules/@dotmix/compiler-codegen/dist/index.js";
import { compileToSsr } from "../../node_modules/@dotmix/compiler-ssr/dist/index.js";
import * as MixRuntime from "../../node_modules/@dotmix/runtime/dist/index.js";

const CHILD_SRC = `export default function Child(props: { label?: string }) {
  return (<section data-label={props.label}><slot>child fallback</slot></section>);
}
`;
const PARENT_SRC = `import Child from "./Child.tix";
export default function Parent(props: { secret?: string }) {
  return (<div><Child label="x" /><slot /></div>);
}
`;

function setupDom() {
  const win = new Window({ url: "http://localhost/" });
  for (const key of ["window", "document"]) globalThis[key] = key === "window" ? win : win.document;
  for (const key of ["HTMLElement", "SVGElement", "Element", "Node", "Text", "Comment", "DocumentFragment", "Event", "CustomEvent"]) {
    globalThis[key] = win[key];
  }
  return win;
}

function describeModule(src, filename) {
  const ast = parse(src, { filename });
  return analyze(ast, { filename, source: src });
}

function loadClient(src, filename, exportName, deps = {}) {
  const gen = generate(describeModule(src, filename), { filename });
  const code = gen.code
    .replace(/import\s*\{([^}]+)\}\s*from\s+["']@dotmix\/runtime(?:\/[a-z-]+)*["'];?/g, (_, list) => {
      const bindings = list.split(",").map((s) => s.trim().replace(/\s+as\s+/g, ": ")).join(", ");
      return `const { ${bindings} } = __MixRuntime;`;
    })
    .replace(/^import\s+\w+\s+from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/export\s+default\s+[A-Za-z0-9_$]+;?/g, "")
    .replace(/export\s+function\s+([A-Za-z0-9_$]+)/g, "function $1");
  return new Function("__MixRuntime", ...Object.keys(deps), `${code}\nreturn ${exportName};`)(
    MixRuntime,
    ...Object.values(deps)
  );
}

function loadServer(src, filename, deps = {}) {
  const ssr = compileToSsr(describeModule(src, filename), undefined, { filename, source: src, includeHydrationMarkers: false });
  const code = ssr.code
    .replace(/^import\s+[\s\S]*?;\s*$/gm, "")
    .replace(/export function /g, "function ")
    .replace(/export const /g, "const ")
    .replace(/export default /g, "");
  return new Function(...Object.keys(deps), `${code}\nreturn renderToString;`)(...Object.values(deps));
}

const normalize = (html) => html.replace(/<!--[\s\S]*?-->/g, "").replace(/>\s+</g, "><").trim();

describe("a child component gets only its own props on server and client", () => {
  it("the child's slot renders its own fallback identically", () => {
    setupDom();
    const serverChild = { renderToString: loadServer(CHILD_SRC, "Child.tix") };
    const serverHtml = loadServer(PARENT_SRC, "Parent.tix", { Child: serverChild })({
      secret: "s3cret",
      children: () => "<p>parent kids</p>"
    });

    const ClientChild = loadClient(CHILD_SRC, "Child.tix", "Child");
    const ClientParent = loadClient(PARENT_SRC, "Parent.tix", "Parent", { Child: ClientChild });
    const container = document.createElement("div");
    let disposeRoot;
    MixRuntime.createRoot((dispose) => {
      disposeRoot = dispose;
      const kids = document.createElement("p");
      kids.textContent = "parent kids";
      const nodes = ClientParent({ secret: "s3cret", children: () => kids });
      for (const n of Array.isArray(nodes) ? nodes : [nodes]) container.appendChild(n);
    });

    assert.equal(normalize(serverHtml), '<div><section data-label="x">child fallback</section><p>parent kids</p></div>');
    assert.equal(normalize(container.innerHTML), normalize(serverHtml));
    assert.ok(!container.innerHTML.includes("s3cret"));
    disposeRoot();
  });
});
