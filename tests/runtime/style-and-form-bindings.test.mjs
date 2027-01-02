// Regressions for dotMix 0.7.2:
// - #8  bind:value on a number input could not be cleared (empty became 0);
// - #9  a style string was split on every ";" and any ";" was rejected, so
//       data:...;base64 backgrounds were impossible and quoted semicolons
//       corrupted the neighbouring declarations;
// - #10 the css policy returned the escape-decoded value (`"\22"` -> `"""`);
// - #11 mix-html inside a spread threw and aborted the rest of the spread.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRoot, signal } from "../../packages/runtime/dist/core/index.js";
import { bindValue, setAttribute } from "../../packages/runtime/dist/dom/attributes.js";
import { __mixSpreadAttrs } from "../../packages/runtime/dist/dom/directives/attrs-styles.js";
import { setSafeStyleProperty, validateStylePropertyValue } from "../../packages/runtime/dist/security/css-policy.js";
import { splitCssDeclarations, findCssValueProblem } from "../../packages/runtime/dist/security/css-syntax.js";
import { captureWarnings, fakeElement, fakeInput } from "../support/fake-dom.mjs";

const PNG = "data:image/png;base64,iVBORw0KGgo=";

describe("#8 bind:value on number inputs", () => {
  it("clearing the field sends null and leaves it empty", () => {
    createRoot((dispose) => {
      const amount = signal(5);
      const el = fakeInput("number");
      bindValue(el, () => amount(), (v) => amount.set(v));
      assert.equal(el.value, "5");
      el.type_("");
      assert.equal(amount(), null, "empty is represented, not turned into 0");
      assert.equal(el.value, "", "the field stays empty");
      el.type_("7");
      assert.equal(amount(), 7);
      dispose();
    });
  });

  it("does not rewrite the field while the typed text equals the state", () => {
    createRoot((dispose) => {
      const amount = signal(1);
      const el = fakeInput("number");
      bindValue(el, () => amount(), (v) => amount.set(v));
      const writesBefore = el.writes;
      el.type_("1.50");
      assert.equal(amount(), 1.5);
      assert.equal(el.value, "1.50", "the typed form is kept");
      assert.equal(el.writes, writesBefore, "no write-back while typing");
      amount.set(NaN);
      assert.equal(el.value, "", "NaN shows as an empty field");
      dispose();
    });
  });
});

describe("#9 style strings and values with semicolons", () => {
  it("splits only on declaration semicolons", () => {
    assert.deepEqual(splitCssDeclarations(`background-image: url(${PNG}); color: red`), [
      `background-image: url(${PNG})`,
      "color: red"
    ]);
    assert.deepEqual(splitCssDeclarations(`content: "a;b"; color: blue;`), [`content: "a;b"`, "color: blue"]);
    assert.equal(splitCssDeclarations(`content: "a; color: red`), null, "an unterminated string is refused");
    assert.deepEqual(
      splitCssDeclarations("color: red; } body { display: none"),
      ["color: red", "} body { display: none"],
      "a brace stays inside its own declaration, which the value check then drops"
    );
    assert.deepEqual(
      splitCssDeclarations("color: red; background-image: url(javascript:alert(1))"),
      ["color: red", "background-image: url(javascript:alert(1))"],
      "a stray parenthesis does not take the safe declarations down with it"
    );
  });

  it("a data: background works as a string style and as an object style", () => {
    const viaString = fakeElement();
    const warnings = captureWarnings(() =>
      setAttribute(viaString, "style", `background-image: url("${PNG}"); content: "x;y"; color: red`)
    );
    assert.deepEqual(warnings, []);
    assert.equal(viaString.style.getPropertyValue("background-image"), `url("${PNG}")`);
    assert.equal(viaString.style.getPropertyValue("content"), `"x;y"`, "the quoted semicolon stays in its value");
    assert.equal(viaString.style.getPropertyValue("color"), "red", "the next declaration is intact");

    const viaObject = fakeElement();
    setAttribute(viaObject, "style", { backgroundImage: `url(${PNG})` });
    assert.equal(viaObject.style.getPropertyValue("background-image"), `url(${PNG})`);
  });

  it("drops only the unsafe declaration of a style string", () => {
    const el = fakeElement();
    const warnings = captureWarnings(() =>
      setAttribute(el, "style", "color: red; } body { display: none; background-image: url(javascript:alert(1)); width: 2px")
    );
    assert.equal(el.style.getPropertyValue("color"), "red");
    assert.equal(el.style.getPropertyValue("width"), "2px");
    assert.equal(el.style.getPropertyValue("background-image"), "");
    assert.ok(warnings.length >= 2, warnings.join(" | "));
  });

  it("still refuses real delimiters, escaped delimiters and unsafe URLs", () => {
    for (const bad of ["red; background: blue", "red\\3b color:blue", "10px\\7d body{x:y}", "red /* x */"]) {
      assert.notEqual(findCssValueProblem(bad), null, bad);
      assert.throws(() => validateStylePropertyValue("color", bad), /MIX_SEC_CSS_PROPERTY|injection/, bad);
    }
    assert.throws(
      () => setSafeStyleProperty(fakeElement(), "backgroundImage", "url(data:text/html;base64,PHNjcmlwdD4=)"),
      (err) => err.code === "MIX_SEC_UNSAFE_URL"
    );
  });
});

describe("#10 css policy returns the raw value", () => {
  it("keeps escapes as written", () => {
    assert.equal(validateStylePropertyValue("content", '"\\22"'), '"\\22"');
    const el = fakeElement();
    setSafeStyleProperty(el, "content", '"\\22"');
    assert.equal(el.style.getPropertyValue("content"), '"\\22"');
  });

  it("still checks the decoded form for hidden URLs", () => {
    assert.throws(
      () => validateStylePropertyValue("background-image", "url(\\6a avascript:alert(1))"),
      (err) => err.code === "MIX_SEC_UNSAFE_URL"
    );
  });
});

describe("#11 mix-html inside a spread", () => {
  it("is dropped with a warning and the rest of the spread is applied", () => {
    createRoot((dispose) => {
      const el = fakeElement();
      const warnings = captureWarnings(() =>
        __mixSpreadAttrs(el, () => ({ title: "a", "mix-html": "<img src=x onerror=alert(1)>", "data-x": "b" }))
      );
      assert.equal(el.getAttribute("title"), "a");
      assert.equal(el.getAttribute("data-x"), "b", "attributes after mix-html are still set");
      assert.equal(el.getAttribute("mix-html"), null);
      assert.equal(el.innerHTML, undefined, "no HTML was written");
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /MIX_SEC_HTML_CONTEXT.*mix-html/);
      dispose();
    });
  });
});
