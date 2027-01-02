// Regressions for dotMix 0.7.2 on the real dev server: a malformed percent
// escape killed the process, a sibling folder sharing the root's name was
// readable, and --cors applied `Access-Control-Allow-Origin: *` to /__mix/*.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDevServer } from "../../packages/cli/dist/index.js";
import { rawRequest } from "../support/http-raw.mjs";

describe("dev server request guard", () => {
  let parent;
  let rootDir;
  let server;

  before(async () => {
    parent = fs.mkdtempSync(path.join(os.tmpdir(), "mix-dev-guard-"));
    rootDir = path.join(parent, "app");
    fs.mkdirSync(path.join(rootDir, "src"), { recursive: true });
    fs.mkdirSync(path.join(parent, "app-old"), { recursive: true });
    fs.writeFileSync(path.join(rootDir, "package.json"), JSON.stringify({ name: "guard", type: "module" }));
    fs.writeFileSync(path.join(rootDir, ".env"), "API_KEY=super-secret\n");
    fs.writeFileSync(path.join(rootDir, "src", "util.js"), "export const x = 1;\n");
    fs.writeFileSync(path.join(parent, "app-old", "leak.js"), "export const leaked = 'TOP-SECRET';\n");
    server = await createDevServer({ rootDir, port: 0, silent: true, cors: true });
  });

  after(async () => {
    if (server) await server.close();
    fs.rmSync(parent, { recursive: true, force: true });
  });

  it("answers a malformed percent escape with 400 and keeps running", async () => {
    const bad = await rawRequest(server.port, { path: "/%E0%A4%A" });
    assert.equal(bad.status, 400);
    const badFrame = await rawRequest(server.port, { path: "/__mix/%E0%A4%A" });
    assert.equal(badFrame.status, 400);
    const ok = await rawRequest(server.port, { path: "/src/util.js" });
    assert.equal(ok.status, 200);
  });

  it("does not serve a module from a sibling folder that shares the root's name", async () => {
    const res = await rawRequest(server.port, { path: "/..%2Fapp-old%2Fleak.js" });
    assert.ok(!res.body.includes("TOP-SECRET"), `status ${res.status}`);
  });

  it("keeps CORS on modules but never on /__mix/* endpoints", async () => {
    const mod = await rawRequest(server.port, { path: "/src/util.js", headers: { Origin: "https://site.example" } });
    assert.equal(mod.headers["access-control-allow-origin"], "*");
    const frame = await rawRequest(server.port, {
      path: "/__mix/frame?file=.env&line=1&col=1",
      headers: { Origin: "https://evil.example" }
    });
    assert.equal(frame.headers["access-control-allow-origin"], undefined);
    assert.equal(frame.status, 403);
    assert.ok(!frame.body.includes("super-secret"));
    const preflight = await rawRequest(server.port, {
      method: "OPTIONS",
      path: "/__mix/open-in-editor",
      headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" }
    });
    assert.equal(preflight.headers["access-control-allow-origin"], undefined);
  });
});
