// H2 (audit 0.6.0): inline event-handler attributes must be blocked fail-closed. A fixed list of
// known handlers lets every handler it misses through (oncommand, onselectstart,
// onwebkitanimationend, onbeforecopy, …), and browsers keep adding new ones. Every `on` + ASCII
// letters name is a handler candidate and is dropped, except a few known inert names. The client
// runtime and the SSR preamble must agree on every name. No DOM library is needed.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SSR_RUNTIME_PREAMBLE } from "../../packages/compiler-ssr/dist/index.js";
import { isForbiddenAttribute } from "../../packages/runtime/dist/dom/attributes.js";

const { __escapeAttr } = new Function(`${SSR_RUNTIME_PREAMBLE}\nreturn { __escapeAttr };`)();

// Handlers the 0.6.0 list missed (audit H2), plus newer and vendor-prefixed ones.
const MISSED_HANDLERS = [
  "onselectstart", "onselectionchange", "oncommand", "onpagereveal", "onpageswap",
  "onscrollsnapchange", "onscrollsnapchanging", "onwebkitanimationend", "onwebkitanimationiteration",
  "onwebkitanimationstart", "onwebkittransitionend", "onbeforecopy", "onbeforecut", "onbeforepaste",
  "onfullscreenchange", "onfullscreenerror", "onpointerlockchange", "onvisibilitychange", "onsomefutureevent"
];
const KNOWN_HANDLERS = ["onclick", "onerror", "onload", "onmouseover", "onfocus", "onanimationend"];
const CASE_AND_CONTROL_VARIANTS = ["OnCommand", "ONSELECTSTART", "onWebkitAnimationEnd", "on\u0000click", "onc\tlick"];
const INERT_NAMES = ["once", "online", "onboarding", "on-custom", "on:click", "on", "o", "data-onclick", "aria-owns", "one-time", "on_x"];

describe("event-handler attributes are blocked fail-closed (H2)", () => {
  it("the client runtime forbids every handler name, including ones the old list missed", () => {
    for (const name of [...MISSED_HANDLERS, ...KNOWN_HANDLERS, "onCommand", "ONSELECTSTART"]) {
      assert.equal(isForbiddenAttribute(name), true, name);
    }
  });

  it("the SSR preamble writes no handler name, in any letter case", () => {
    for (const name of [...MISSED_HANDLERS, ...KNOWN_HANDLERS, ...CASE_AND_CONTROL_VARIANTS]) {
      assert.equal(__escapeAttr(name, "alert(1)"), "", name);
      assert.equal(__escapeAttr(name, true), "", `${name} as boolean`);
    }
  });

  it("known inert on-prefixed names stay allowed on both sides", () => {
    for (const name of INERT_NAMES) {
      assert.equal(isForbiddenAttribute(name), false, name);
      assert.equal(__escapeAttr(name, "yes"), ` ${name}="yes"`, name);
    }
  });

  it("client and server agree on every name", () => {
    const names = [...MISSED_HANDLERS, ...KNOWN_HANDLERS, ...INERT_NAMES, "srcdoc", "SRCDOC", "title", "href"];
    const mismatches = [];
    for (const name of names) {
      const clientBlocks = isForbiddenAttribute(name);
      const serverBlocks = __escapeAttr(name, "x") === "";
      if (clientBlocks !== serverBlocks) mismatches.push(`${name}: client ${clientBlocks}, server ${serverBlocks}`);
    }
    assert.deepEqual(mismatches, []);
  });
});
