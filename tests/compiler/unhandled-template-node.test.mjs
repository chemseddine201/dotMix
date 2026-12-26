// A template node that no emitter handles must fail compilation with a coded internal diagnostic
// instead of disappearing from the client or server output (CP-1). These tests use only the
// frontend, semantic and SSR packages plus the codegen dispatcher module, so they run without css-tree.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../../packages/compiler-frontend/dist/index.js";
import { compileToSsr, emitSsrDirectiveNode } from "../../packages/compiler-ssr/dist/index.js";
import { emitDirectiveTemplateNode } from "../../packages/compiler-codegen/dist/directives/index.js";
import { DiagnosticCodes, MixDiagnosticError } from "../../packages/diagnostics/dist/index.js";

const span = { start: { line: 4, column: 7, offset: 40 }, end: { line: 4, column: 12, offset: 45 }, file: "Bogus.mix" };
const bogusNode = { type: "FutureDirectiveBlock", span, children: [] };

function assertUnhandled(run, stagePattern) {
  assert.throws(run, (error) => {
    assert.ok(error instanceof MixDiagnosticError, `expected MixDiagnosticError, got ${error}`);
    assert.equal(error.code, DiagnosticCodes.MIX_INTERNAL_UNHANDLED_NODE);
    assert.equal(error.diagnostic.severity, "error");
    assert.deepEqual(error.diagnostic.span, span, "the diagnostic points at the node");
    assert.match(error.diagnostic.message, /"FutureDirectiveBlock"/);
    assert.match(error.diagnostic.message, stagePattern);
    return true;
  });
}

describe("unhandled template nodes are compile errors (CP-1)", () => {
  it("client codegen dispatcher throws MIX_INTERNAL_UNHANDLED_NODE instead of emitting nothing", () => {
    assertUnhandled(() => emitDirectiveTemplateNode({}, bogusNode, "__parent", new Map(), false), /client codegen/);
  });

  it("SSR dispatcher throws for an unknown node type and still answers false for node types the SSR compiler renders itself", () => {
    assertUnhandled(() => emitSsrDirectiveNode({}, bogusNode, new Set()), /server rendering/);
    for (const type of ["Text", "Interpolation", "Comment", "Element", "DynamicElement", "ComponentCall", "IfBlock", "EachBlock", "SlotOutlet", "AwaitBlock", "Hydrate"]) {
      assert.equal(emitSsrDirectiveNode({}, { type, span }, new Set()), false, type);
    }
  });

  it("compileToSsr fails on an unknown node anywhere in the template instead of dropping it", () => {
    const ast = parse(`<div><p>kept</p></div>\n`, { filename: "Bogus.mix" });
    const [root] = ast.template;
    const tampered = { ...ast, template: [{ ...root, children: [...root.children, bogusNode] }] };
    assertUnhandled(() => compileToSsr(tampered, undefined, { includeHydrationMarkers: false }), /server rendering/);
  });

  it("compileToSsr still omits template comments from server HTML (unchanged, now an explicit case)", () => {
    const ast = parse(`<div><!-- note --><p>kept</p></div>\n`, { filename: "Comment.mix" });
    const { code } = compileToSsr(ast, undefined, { includeHydrationMarkers: false });
    const body = code.replace(/^import\s[^\n]*\n/gm, "").replace(/export\s+(async\s+)?function/g, "$1function").replace(/export\s+const\s+/g, "const ");
    const { renderToString } = new Function(`${body}\nreturn { renderToString };`)();
    assert.equal(renderToString(), "<div><p>kept</p></div>");
  });
});
