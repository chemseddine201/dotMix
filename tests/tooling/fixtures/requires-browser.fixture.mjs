// Fixture for browser-requirement.test.mjs: a suite gated on a real browser exactly as the CDP suites are.
import { describe, it } from "node:test";
import { browserSkipReason } from "../../helpers/cdp-browser.mjs";

describe("needs a real browser", { skip: browserSkipReason }, () => {
  it("runs only with a browser", () => {});
});
