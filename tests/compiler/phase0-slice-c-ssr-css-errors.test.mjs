// Phase0 slice C (#17, #19): failures must surface as errors, never as silent empty output.
// #17 compileToSsr(ast) used to swallow analyze() failures and compile with an empty
//     signalNames set, so bare signals were not auto-invoked and bad components rendered.
// #19 preprocessCss used to replace a missing @import/@use partial, an import cycle and an
//     unknown @include mixin with "" (and left an unknown Less mixin call in the output),
//     so broken stylesheets compiled to silently incomplete CSS.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../../packages/compiler-frontend/dist/index.js";
import { compileToSsr } from "../../packages/compiler-ssr/dist/index.js";
import { preprocessCss } from "../../packages/compiler-css/dist/index.js";
import { DiagnosticCodes, MixDiagnosticError } from "../../packages/diagnostics/dist/index.js";

function assertDiagnostic(run, code, messagePattern) {
  assert.throws(run, (error) => {
    assert.ok(error instanceof MixDiagnosticError, `expected MixDiagnosticError, got ${error}`);
    assert.equal(error.code, code);
    assert.equal(error.diagnostic.severity, "error");
    assert.match(error.message, messagePattern);
    return true;
  });
}

describe("#17 SSR analysis failures surface instead of empty signalNames", () => {
  it("compileToSsr(ast) throws the analysis diagnostic for an unresolved identifier", () => {
    const source = `<script>\nimport { signal } from "@dotmix/runtime";\nconst count = signal(42);\n</script>\n<div>{count} {missingName}</div>\n`;
    const ast = parse(source, { filename: "Bad.mix" });
    assertDiagnostic(
      () => compileToSsr(ast, undefined, { includeHydrationMarkers: false }),
      DiagnosticCodes.MIX_ERR_UNRESOLVED_IDENTIFIER,
      /missingName/
    );
  });

  it("compileToSsr(ast) still auto-invokes bare signals when analysis succeeds", () => {
    const source = `<script>\nimport { signal } from "@dotmix/runtime";\nconst count = signal(42);\n</script>\n<div>{count}</div>\n`;
    const ast = parse(source, { filename: "Good.mix" });
    const { code } = compileToSsr(ast, undefined, { includeHydrationMarkers: false });
    assert.ok(code.includes("count()"), `bare signal must be auto-invoked:\n${code}`);
  });
});

describe("#19 CSS preprocessor failures are errors, not empty output", () => {
  const missing = (source, options) => () => preprocessCss(source, { readFile: () => null, ...options });

  it("missing @import partial throws, naming the specifier and importer", () => {
    assertDiagnostic(
      missing(`@import "./nope.scss"; .a { color: red; }`, { lang: "scss", filename: "/app/a.scss" }),
      DiagnosticCodes.MIX_ERR_PREPROCESSOR_MISSING,
      /@import "\.\/nope\.scss".*\/app\/a\.scss/
    );
  });

  it("missing @use partial throws", () => {
    assertDiagnostic(
      missing(`@use "./nope" as *; .a { color: red; }`, { lang: "scss", filename: "/app/a.scss" }),
      DiagnosticCodes.MIX_ERR_PREPROCESSOR_MISSING,
      /@use "\.\/nope"/
    );
  });

  it("missing external (bare package) stylesheet throws", () => {
    assertDiagnostic(
      missing(`@import "bootstrap/scss/bootstrap"; .a { color: red; }`, { lang: "scss", filename: "/app/a.scss" }),
      DiagnosticCodes.MIX_ERR_PREPROCESSOR_MISSING,
      /bootstrap\/scss\/bootstrap/
    );
  });

  it("a partial importing a missing partial throws, naming the nested importer", () => {
    const files = { "/app/b.scss": `@import "./gone.scss"; .b { color: blue; }` };
    assertDiagnostic(
      () => preprocessCss(`@import "./b.scss"; .a { color: red; }`, {
        lang: "scss",
        filename: "/app/a.scss",
        readFile: (p) => files[p] ?? null,
      }),
      DiagnosticCodes.MIX_ERR_PREPROCESSOR_MISSING,
      /gone\.scss.*\/app\/b\.scss/
    );
  });

  it("missing Less and PostCSS partials throw too", () => {
    assertDiagnostic(
      missing(`@import "./nope.less"; .a { color: red; }`, { lang: "less", filename: "/app/a.less" }),
      DiagnosticCodes.MIX_ERR_PREPROCESSOR_MISSING,
      /nope\.less/
    );
    assertDiagnostic(
      missing(`@import "./nope.pcss"; .a { color: red; }`, { lang: "pcss", filename: "/app/a.pcss" }),
      DiagnosticCodes.MIX_ERR_PREPROCESSOR_MISSING,
      /nope\.pcss/
    );
  });

  it("external URL @import passes through the preprocessor for the compile stage to judge", () => {
    // Re-audit Slice C: plain-CSS passthrough imports are valid Sass; the
    // compile stage accepts them in global CSS and rejects them scoped.
    const { code } = preprocessCss(`@import "https://cdn.example/x.css"; .a { color: red; }`, {
      lang: "scss",
      filename: "/app/a.scss",
    });
    assert.ok(code.startsWith('@import "https://cdn.example/x.css";'), code);
  });

  it("an @import cycle throws with the chain instead of dropping the repeat", () => {
    const files = {
      "/app/a.scss": `@import "./b.scss"; .a { color: red; }`,
      "/app/b.scss": `@import "./a.scss"; .b { color: blue; }`,
    };
    assertDiagnostic(
      () => preprocessCss(files["/app/a.scss"], {
        lang: "scss",
        filename: "/app/a.scss",
        readFile: (p) => files[p] ?? null,
      }),
      DiagnosticCodes.MIX_ERR_PARSE_SYNTAX,
      /[Cc]ircular.*a\.scss.*b\.scss.*a\.scss/
    );
  });

  it("a self-import is a cycle", () => {
    const self = `@import "./a.scss"; .a { color: red; }`;
    assertDiagnostic(
      () => preprocessCss(self, {
        lang: "scss",
        filename: "/app/a.scss",
        readFile: (p) => (p === "/app/a.scss" ? self : null),
      }),
      DiagnosticCodes.MIX_ERR_PARSE_SYNTAX,
      /[Cc]ircular/
    );
  });

  it("a diamond @import re-inlines for cascade order instead of erroring or dropping", () => {
    const files = {
      "/app/b.scss": `@import "./d.scss"; .b { color: blue; }`,
      "/app/c.scss": `@import "./d.scss"; .c { color: green; }`,
      "/app/d.scss": `.d { color: pink; }`,
    };
    const { code, dependencies } = preprocessCss(`@import "./b.scss"; @import "./c.scss"; .a { color: red; }`, {
      lang: "scss",
      filename: "/app/a.scss",
      readFile: (p) => files[p] ?? null,
    });
    assert.equal(code.match(/\.d \{/g).length, 2, `shared partial inlined at each @import (Sass cascade):\n${code}`);
    assert.ok(code.includes(".b {") && code.includes(".c {") && code.includes(".a {"));
    assert.ok(dependencies.includes("/app/d.scss"));
  });

  it("unknown SCSS @include mixin throws instead of expanding to nothing", () => {
    assertDiagnostic(
      () => preprocessCss(`.a { @include nope(1px); color: red; }`, { lang: "scss", filename: "/app/a.scss" }),
      DiagnosticCodes.MIX_ERR_UNRESOLVED_IDENTIFIER,
      /@include nope/
    );
  });

  it("namespaced @include without a bound @use namespace throws instead of ignoring the namespace", () => {
    // Re-audit Slice C: the namespace used to be discarded, so a same-named
    // local mixin expanded silently. Bound namespaces are covered by the
    // phase0-reaudit-slice-c tests.
    assertDiagnostic(
      () => preprocessCss(`@mixin pill { border-radius: 6px; } .a { @include t.pill; }`, {
        lang: "scss",
        filename: "/app/a.scss",
      }),
      DiagnosticCodes.MIX_ERR_UNRESOLVED_IDENTIFIER,
      /t\.pill/
    );
    assertDiagnostic(
      () => preprocessCss(`.a { @include t.nope; }`, { lang: "scss", filename: "/app/a.scss" }),
      DiagnosticCodes.MIX_ERR_UNRESOLVED_IDENTIFIER,
      /t\.nope/
    );
  });

  it("unknown Less mixin call throws instead of staying in the output CSS", () => {
    assertDiagnostic(
      () => preprocessCss(`.a { .nope(1px); color: red; }`, { lang: "less", filename: "/app/a.less" }),
      DiagnosticCodes.MIX_ERR_UNRESOLVED_IDENTIFIER,
      /\.nope\(\)/
    );
  });

  it("a plain Less class rule is callable as a mixin and stays in the output", () => {
    const { code } = preprocessCss(`.rounded { border-radius: 5px; } .a { .rounded(); color: red; }`, {
      lang: "less",
      filename: "/app/a.less",
    });
    assert.ok(code.includes(".rounded {"), code);
    assert.ok(/\.a \{[^}]*border-radius: 5px/.test(code), code);
    assert.ok(!code.includes(".rounded();"), code);
  });
});
