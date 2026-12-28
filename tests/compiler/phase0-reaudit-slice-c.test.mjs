// Phase 0 re-audit Slice C (CSS/SSR): silent-failure paths must surface.
// Missing external CSS throws in every host; lang/src styles preprocess;
// valid @charset/@import-font/SCSS-passthrough/sass:math/@content/Less
// import options work or error explicitly; SSR analysis is complete.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse } from "../../packages/compiler-frontend/dist/index.js";
import { analyze } from "../../packages/compiler-semantic/dist/index.js";
import { generate } from "../../packages/compiler-codegen/dist/index.js";
import { compileToSsr } from "../../packages/compiler-ssr/dist/index.js";
import { preprocessCss, compileCss } from "../../packages/compiler-css/dist/index.js";
import { build, check } from "../../packages/cli/dist/index.js";
import { compileSsrWorkspace } from "../../packages/cli/dist/static-ssr-loader.js";
import { mix } from "../../packages/vite-plugin/dist/index.js";

function tmpProject(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mix-slice-c-"));
  const src = path.join(root, "src");
  for (const [rel, content] of Object.entries(files)) {
    const dest = path.join(src, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content, "utf8");
  }
  return { root, src, out: path.join(root, "dist") };
}
const card = (styleTag) => `${styleTag}\n<div class="card">hi</div>\n`;

describe("missing external CSS throws in all four hosts", () => {
  it("cli build: <style src> typo fails the build naming the file", () => {
    const { src, out } = tmpProject({ "Card.mix": card('<style src="./Card.scs"></style>') });
    assert.throws(() => build({ inDir: src, outDir: out, silent: true }), /Card\.scs/);
  });
  it("cli build: script-imported missing global css fails", () => {
    const { src, out } = tmpProject({
      "Card.mix": `<script>import "./styles/global.css";</script>\n<div>hi</div>\n`,
    });
    assert.throws(() => build({ inDir: src, outDir: out, silent: true }), /global\.css/);
  });
  it("mix check: missing <style src> is an error diagnostic, not green", () => {
    const { src } = tmpProject({ "Card.mix": card('<style src="./nope.scss"></style>') });
    const res = check({ dir: src, silent: true });
    assert.equal(res.success, false);
    assert.ok(res.diagnostics.some((d) => /nope\.scss/.test(d.message)), JSON.stringify(res.diagnostics));
  });
  it("mix check compiles CSS: broken inline scss and missing partial fail", () => {
    const bad = tmpProject({ "Card.mix": card('<style lang="scss">.card { color: $nope; }</style>') });
    assert.equal(check({ dir: bad.src, silent: true }).success, false);
    const partial = tmpProject({
      "Card.mix": card('<style lang="scss">@import "./gone"; .card { color: red; }</style>'),
    });
    const res = check({ dir: partial.src, silent: true });
    assert.equal(res.success, false);
    assert.ok(res.diagnostics.some((d) => /gone/.test(d.message)));
    const good = tmpProject({
      "Card.mix": card('<style lang="scss">$c: red; .card { color: $c; }</style>'),
    });
    assert.equal(check({ dir: good.src, silent: true }).success, true);
  });
  it("static SSR loader: missing <style src> throws", () => {
    const { src, out } = tmpProject({ "Card.mix": card('<style src="./nope.scss"></style>') });
    assert.throws(() => compileSsrWorkspace(src, out, "production"), /nope\.scss/);
  });
  it("vite plugin transform: missing <style src> throws", () => {
    const { src } = tmpProject({ "Card.mix": card('<style src="./nope.scss"></style>') });
    const file = path.join(src, "Card.mix");
    const plugin = mix();
    assert.throws(
      () => plugin.transform(fs.readFileSync(file, "utf8"), file),
      /nope\.scss/
    );
  });
  it("frontend extractor surfaces readFile failure instead of empty style", () => {
    assert.throws(
      () => parse(card('<style src="./x.scss"></style>'), {
        filename: "Card.mix",
        readFile: () => { throw new Error("ENOENT x.scss"); },
      }),
      /x\.scss/
    );
  });
  it("codegen: style src / css import without a resolver is an explicit error", () => {
    const ast = parse(card('<style src="./Card.scss"></style>'), { filename: "Card.mix" });
    const desc = analyze(ast, { filename: "Card.mix" });
    assert.throws(() => generate(desc, { filename: "Card.mix" }), /Card\.scss/);
    const ast2 = parse(`<script>import "./global.css";</script><div>hi</div>`, { filename: "Card.mix" });
    const desc2 = analyze(ast2, { filename: "Card.mix" });
    assert.throws(() => generate(desc2, { filename: "Card.mix" }), /global\.css/);
  });
});

describe("lang / src preprocessing", () => {
  it("<style lang=scss> is preprocessed by codegen (vars + nesting)", () => {
    const source = card('<style lang="scss">$c: red; .card { color: $c; &:hover { color: blue; } }</style>');
    const desc = analyze(parse(source, { filename: "Card.mix" }), { filename: "Card.mix", source });
    const out = generate(desc, { filename: "Card.mix" });
    assert.match(out.css, /\.card\[data-mix-[a-z0-9]+\]\{color:red\}/);
    assert.match(out.css, /\.card\[data-mix-[a-z0-9]+\]:hover\{color:blue\}/);
    assert.doesNotMatch(out.css, /\$c/);
  });
  it("<style src=*.scss> pre-filled by the extractor is preprocessed", () => {
    const source = card('<style src="./Card.scss"></style>');
    const ast = parse(source, {
      filename: "Card.mix",
      readFile: () => "$c: green; .card { color: $c; }",
    });
    const desc = analyze(ast, { filename: "Card.mix", source });
    const out = generate(desc, {
      filename: "Card.mix",
      resolveStyle: () => { throw new Error("must not re-read pre-filled style"); },
    });
    assert.match(out.css, /color:green/);
  });
  it("static SSR: src scss preprocesses and partials resolve relative to the style file", () => {
    const { src, out } = tmpProject({
      "components/Card.mix": card('<style src="./Card.scss"></style>'),
      "components/Card.scss": '@import "./tokens"; .card { color: $brand; }',
      "components/_tokens.scss": "$brand: purple;",
      "tokens.scss": "$brand: orange;",
    });
    const ws = compileSsrWorkspace(src, out, "production");
    try {
      const code = fs.readFileSync(path.join(ws.tmpDir, "components/Card.js"), "utf8");
      assert.match(code, /color:purple/);
      assert.doesNotMatch(code, /\$brand|orange/);
    } finally { ws.cleanup(); }
  });
  it("static SSR: inline lang=scss preprocesses with partials relative to component", () => {
    const { src, out } = tmpProject({
      "components/Card.mix": card('<style lang="scss">@import "./tokens"; .card { color: $brand; }</style>'),
      "components/_tokens.scss": "$brand: teal;",
    });
    const ws = compileSsrWorkspace(src, out, "production");
    try {
      const code = fs.readFileSync(path.join(ws.tmpDir, "components/Card.js"), "utf8");
      assert.match(code, /color:teal/);
    } finally { ws.cleanup(); }
  });
});

describe("valid CSS constructs", () => {
  it("global @charset + font @import are preserved, in order, before rules", () => {
    const { code } = compileCss(
      '@charset "UTF-8";\n@import url("https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap");\nbody { margin: 0; }',
      { scoped: false, filename: "global.css" }
    );
    assert.ok(code.startsWith('@charset "UTF-8";'), code);
    assert.match(code, /@import url\("https:\/\/fonts\.googleapis\.com[^"]*"\);/);
    assert.ok(code.indexOf("@import") < code.indexOf("body"), code);
  });
  it("misplaced @charset/@import and local global @import error explicitly", () => {
    assert.throws(() => compileCss('.a{color:red} @charset "UTF-8";', { scoped: false }), /@charset/);
    assert.throws(
      () => compileCss('.a{color:red} @import url("https://x.example/a.css");', { scoped: false }),
      /@import/
    );
    assert.throws(() => compileCss('@import "./reset.css"; .a{color:red}', { scoped: false }), /reset\.css/);
    assert.throws(
      () => compileCss('@import url("javascript:alert(1)"); .a{color:red}', { scoped: false }),
      /@import|Unsafe/
    );
  });
  it("SCSS passthrough: external/media imports preserved, local .css inlined", () => {
    const ext = preprocessCss('@import url("https://fonts.example/f.css"); .a { color: red; }', {
      lang: "scss", filename: "/app/a.scss",
    });
    assert.match(ext.code, /@import url\("https:\/\/fonts\.example\/f\.css"\);/);
    const media = preprocessCss('@import "./b" screen and (min-width: 600px); .a { color: red; }', {
      lang: "scss", filename: "/app/a.scss",
      readFile: (p) => (p.endsWith("b.scss") ? ".b { color: blue; }" : null),
    });
    assert.match(media.code, /@media screen and \(min-width: 600px\) \{[^}]*\.b \{/s);
    const css = preprocessCss('@import "./reset.css"; .a { color: red; }', {
      lang: "scss", filename: "/app/a.scss",
      readFile: (p) => (p.endsWith("reset.css") ? "* { box-sizing: border-box; }" : null),
    });
    assert.match(css.code, /box-sizing: border-box/);
    assert.doesNotMatch(css.code, /@import/);
  });
  it("sass:math functions evaluate; other sass: modules error explicitly", () => {
    const { code } = preprocessCss(
      '@use "sass:math"; .a { width: math.div(10px, 4); opacity: math.percentage(0.5); z-index: math.round(1.6); }',
      { lang: "scss", filename: "/app/a.scss" }
    );
    assert.match(code, /width:\s*2\.5px/);
    assert.match(code, /opacity:\s*50%/);
    assert.match(code, /z-index:\s*2/);
    assert.throws(
      () => preprocessCss('@use "sass:color"; .a { color: red; }', { lang: "scss", filename: "/app/a.scss" }),
      /sass:color.*not supported/s
    );
    assert.throws(
      () => preprocessCss('@use "sass:math"; .a { width: math.nope(1); }', { lang: "scss", filename: "/app/a.scss" }),
      /math\.nope/
    );
  });
  it("@content expands the include block; @content without block is empty", () => {
    const { code } = preprocessCss(
      "@mixin wrap { .x { @content; } } @mixin plain { @content; color: red; } .a { @include wrap { color: blue; } } .b { @include plain; }",
      { lang: "scss", filename: "/app/a.scss" }
    );
    assert.match(code, /\.a \.x \{[^}]*color:\s*blue/s);
    assert.match(code, /\.b \{[^}]*color:\s*red/s);
    assert.doesNotMatch(code, /@content|@include/);
  });
  it("@use with() config overrides !default; namespaced vars/mixins resolve to their module", () => {
    const files = {
      "/app/_t.scss": "$c: red !default; @mixin pill { border-radius: 6px; }",
      "/app/_u.scss": "$c: green; @mixin pill { border-radius: 99px; }",
    };
    const readFile = (p) => files[p] ?? null;
    const configured = preprocessCss('@use "./t" with ($c: blue); .a { color: $c; }', {
      lang: "scss", filename: "/app/a.scss", readFile,
    });
    assert.match(configured.code, /color:\s*blue/);
    const namespaced = preprocessCss(
      '@use "./t" as t; @use "./u" as u; .a { color: t.$c; @include u.pill; } .b { color: u.$c; @include t.pill; }',
      { lang: "scss", filename: "/app/a.scss", readFile }
    );
    assert.match(namespaced.code, /\.a \{[^}]*color:\s*red;[^}]*border-radius:\s*99px/s);
    assert.match(namespaced.code, /\.b \{[^}]*color:\s*green;[^}]*border-radius:\s*6px/s);
  });
  it("unknown SCSS/Less variables error instead of leaking", () => {
    assert.throws(
      () => preprocessCss(".a { color: $nope; }", { lang: "scss", filename: "/app/a.scss" }),
      /\$nope/
    );
    assert.throws(
      () => preprocessCss(".a { color: @nope; }", { lang: "less", filename: "/app/a.less" }),
      /@nope/
    );
  });
  it("Less import options: (reference), (css), (multiple), (optional), unknown option", () => {
    const files = { "/app/b.less": ".b { color: blue; } @c: red;" };
    const readFile = (p) => files[p] ?? null;
    const ref = preprocessCss('@import (reference) "./b.less"; .a { .b(); color: @c; }', {
      lang: "less", filename: "/app/a.less", readFile,
    });
    assert.equal(ref.code.match(/color:\s*blue/g).length, 1, ref.code);
    assert.match(ref.code, /color:\s*red/);
    const css = preprocessCss('@import (css) "./b.less"; .a { color: red; }', {
      lang: "less", filename: "/app/a.less", readFile,
    });
    assert.match(css.code, /@import "\.\/b\.less";/);
    const multi = preprocessCss('@import (multiple) "./b.less"; @import (multiple) "./b.less";', {
      lang: "less", filename: "/app/a.less", readFile,
    });
    assert.equal(multi.code.match(/\.b \{/g).length, 2, multi.code);
    const optional = preprocessCss('@import (optional) "./gone.less"; .a { color: red; }', {
      lang: "less", filename: "/app/a.less", readFile: () => null,
    });
    assert.match(optional.code, /\.a/);
    assert.throws(
      () => preprocessCss('@import (bogus) "./b.less";', { lang: "less", filename: "/app/a.less", readFile }),
      /bogus/
    );
  });
  it("empty partial is not missing; diamond @import keeps cascade order, @use dedupes", () => {
    const empty = preprocessCss('@import "./e"; .a { color: red; }', {
      lang: "scss", filename: "/app/a.scss",
      readFile: (p) => (p === "/app/_e.scss" ? "" : null),
    });
    assert.match(empty.code, /\.a/);
    const files = {
      "/app/b.scss": '@import "./d"; .b { color: blue; }',
      "/app/c.scss": '@import "./d"; .c { color: green; }',
      "/app/d.scss": ".d { color: pink; }",
    };
    const diamond = preprocessCss('@import "./b"; .mid { color: black; } @import "./c";', {
      lang: "scss", filename: "/app/a.scss", readFile: (p) => files[p] ?? null,
    });
    assert.equal(diamond.code.match(/\.d \{/g).length, 2, diamond.code);
    assert.ok(diamond.code.indexOf(".mid") < diamond.code.lastIndexOf(".d {"), diamond.code);
    const useDiamond = preprocessCss('@use "./d"; @use "./d"; .a { color: red; }', {
      lang: "scss", filename: "/app/a.scss", readFile: (p) => files[p] ?? null,
    });
    assert.equal(useDiamond.code.match(/\.d \{/g).length, 1, useDiamond.code);
  });
});

describe("SSR analysis completeness", () => {
  it("scriptless component is analyzed: undefined component/expression throw", () => {
    assert.throws(
      () => compileToSsr(parse("<div><Widget /></div>", { filename: "A.mix" }), undefined, { filename: "A.mix" }),
      /Widget/
    );
    assert.throws(
      () => compileToSsr(parse("<div>{nope}</div>", { filename: "A.mix" }), undefined, { filename: "A.mix" }),
      /nope/
    );
    const ok = compileToSsr(parse("<div>hi</div>", { filename: "A.mix" }), undefined, { filename: "A.mix" });
    assert.match(ok.code, /hi/);
  });
  it("supplied descriptor with error diagnostics throws, naming the file", () => {
    const source = "<script>const x = 1;</script><div>{missingName}</div>";
    const ast = parse(source, { filename: "Bad.mix" });
    const desc = analyze(ast, { filename: "Bad.mix", source, throwOnError: false });
    assert.ok(desc.diagnostics.some((d) => d.severity === "error"));
    assert.throws(
      () => compileToSsr(desc, undefined, { filename: "Bad.mix", source }),
      (err) => /missingName/.test(err.message) && err.diagnostic?.span?.file === "Bad.mix"
    );
  });
  it("analyze-on-compile passes filename/source so spans carry the file", () => {
    const source = "<div>{missingName}</div>";
    assert.throws(
      () => compileToSsr(parse(source, { filename: "Span.mix" }), undefined, { filename: "Span.mix", source }),
      (err) => err.diagnostic?.span?.file === "Span.mix" && err.diagnostic.span.start.line === 1
    );
  });
  it("runtime: undefined component and non-string result throw coded errors", async () => {
    const source = `<script>import Widget from "./Widget.mix";</script><div><Widget /></div>`;
    const { code } = compileToSsr(parse(source, { filename: "A.mix" }), undefined, {
      filename: "A.mix", source, includeHydrationMarkers: false,
    });
    assert.match(code, /MIX_ERR_UNRESOLVED_IDENTIFIER/);
    const run = (widget) => {
      const body = code.replace(/^import[^;]+;$/m, "").replace(/^export /gm, "");
      return new Function("Widget", `${body}; return renderToString;`)(widget);
    };
    assert.throws(() => run(undefined)(), /Widget.*not defined|not a function/s);
    assert.throws(() => run(() => 42)(), /Widget.*string/s);
    assert.match(run(() => "<span>ok</span>")(), /<span>ok<\/span>/);
    assert.match(run({ renderToString: () => "<b>obj</b>" })(), /<b>obj<\/b>/);
  });
});
