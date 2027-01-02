/* global URL */
// Regressions for dotMix 0.7.2 dev/preview server issues:
// - one request with a malformed percent escape killed the server process;
// - the root check used startsWith(root) without a separator, so a sibling
//   folder such as dist-old was readable;
// - /__mix/frame returned any project file (including .env) line by line, to
//   any Host and (with --cors) to any website, and open-in-editor accepted GET.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createPreviewServer } from "../../packages/cli/dist/commands/preview.js";
import { handleDevErrorEndpoint, DEV_TOKEN_HEADER } from "../../packages/cli/dist/dev-errors.js";
import {
  isCrossSiteRequest,
  isPathInside,
  isTrustedDevHost,
  safeDecodePathname
} from "../../packages/cli/dist/request-guard.js";
import { rawRequest } from "../support/http-raw.mjs";

function listen(server) {
  return new Promise((resolve) => {
    if (server.listening) resolve(server.address().port);
    else server.once("listening", () => resolve(server.address().port));
  });
}

describe("request-guard helpers", () => {
  it("safeDecodePathname returns null for a malformed escape instead of throwing", () => {
    assert.equal(safeDecodePathname("/a%20b"), "/a b");
    assert.equal(safeDecodePathname("/%E0%A4%A"), null);
    assert.equal(safeDecodePathname("/%"), null);
  });

  it("isPathInside refuses a sibling folder that shares the root's prefix", () => {
    const root = path.join(os.tmpdir(), "app");
    assert.equal(isPathInside(root, path.join(root, "src", "a.js")), true);
    assert.equal(isPathInside(root, root), true);
    assert.equal(isPathInside(root, path.join(root, "..foo")), true, "a name starting with .. is still inside");
    assert.equal(isPathInside(root, `${root}-old${path.sep}secret.txt`), false);
    assert.equal(isPathInside(root, path.join(root, "..", "other")), false);
  });

  it("isTrustedDevHost accepts loopback names, the configured host, and private IPs only when listening on the LAN", () => {
    assert.equal(isTrustedDevHost("127.0.0.1:5173", "127.0.0.1"), true);
    assert.equal(isTrustedDevHost("127.8.9.1:5173", "127.0.0.1"), true);
    assert.equal(isTrustedDevHost("localhost:5173", "127.0.0.1"), true);
    assert.equal(isTrustedDevHost("app.localhost:5173", "127.0.0.1"), true);
    assert.equal(isTrustedDevHost("[::1]:5173", "127.0.0.1"), true);
    assert.equal(isTrustedDevHost("dev.box:5173", "dev.box"), true);
    assert.equal(isTrustedDevHost("attacker.example:5173", "127.0.0.1"), false);
    assert.equal(isTrustedDevHost(undefined, "127.0.0.1"), false);
    assert.equal(isTrustedDevHost("", "127.0.0.1"), false);
  });

  it("isTrustedDevHost never accepts a public IP, and accepts a private IP only for a LAN bind", () => {
    // Bound to loopback: no other address is expected to reach the server.
    assert.equal(isTrustedDevHost("192.168.1.20:5173", "127.0.0.1"), false);
    assert.equal(isTrustedDevHost("10.0.0.5:5173", "localhost"), false);
    // Bound to every interface or to a LAN address: private ranges only.
    for (const bind of ["0.0.0.0", "::", "192.168.1.20"]) {
      assert.equal(isTrustedDevHost("192.168.1.20:5173", bind), true, bind);
      assert.equal(isTrustedDevHost("10.1.2.3:5173", bind), true, bind);
      assert.equal(isTrustedDevHost("172.20.0.9:5173", bind), true, bind);
      assert.equal(isTrustedDevHost("[fd12:3456::1]:5173", bind), true, bind);
      assert.equal(isTrustedDevHost("8.8.8.8:5173", bind), false, `public IP with ${bind}`);
      assert.equal(isTrustedDevHost("172.32.0.1:5173", bind), false, `172.32 is public, ${bind}`);
      assert.equal(isTrustedDevHost("[2001:db8::1]:5173", bind), false, `public IPv6 with ${bind}`);
      assert.equal(isTrustedDevHost("attacker.example:5173", bind), false, bind);
    }
    assert.equal(isTrustedDevHost("999.1.1.1:5173", "0.0.0.0"), false, "not an IP");
  });

  it("isCrossSiteRequest reads Sec-Fetch-Site", () => {
    assert.equal(isCrossSiteRequest({ headers: { "sec-fetch-site": "cross-site" } }), true);
    assert.equal(isCrossSiteRequest({ headers: { "sec-fetch-site": "same-origin" } }), false);
    assert.equal(isCrossSiteRequest({ headers: {} }), false);
  });
});

describe("preview server request handling", () => {
  let tmp;
  let server;
  let port;

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mix-preview-guard-"));
    fs.mkdirSync(path.join(tmp, "dist"));
    fs.mkdirSync(path.join(tmp, "dist-old"));
    fs.writeFileSync(path.join(tmp, "dist", "index.html"), "<!doctype html><p>home</p>");
    fs.writeFileSync(path.join(tmp, "dist-old", "secret.txt"), "TOP-SECRET");
    server = await createPreviewServer({ dir: path.join(tmp, "dist"), port: 0, host: "127.0.0.1", silent: true, open: false });
    port = await listen(server);
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("answers a malformed percent escape with 400 and keeps serving", async () => {
    const bad = await rawRequest(port, { path: "/%E0%A4%A" });
    assert.equal(bad.status, 400);
    const ok = await rawRequest(port, { path: "/" });
    assert.equal(ok.status, 200);
    assert.match(ok.body, /home/);
  });

  it("never serves a file from a sibling folder that shares the root's name", async () => {
    const res = await rawRequest(port, { path: "/..%2F..%2Fdist-old%2Fsecret.txt" });
    assert.notEqual(res.status, 200);
    assert.ok(!res.body.includes("TOP-SECRET"));
    const res2 = await rawRequest(port, { path: "/../dist-old/secret.txt" });
    assert.ok(!res2.body.includes("TOP-SECRET"));
  });
});

describe("dev-only /__mix endpoints", () => {
  let tmp;
  let server;
  let port;
  const token = "test-token-123";

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mix-dev-endpoints-"));
    fs.mkdirSync(path.join(tmp, "src"));
    fs.writeFileSync(path.join(tmp, ".env"), "API_KEY=super-secret\n");
    fs.writeFileSync(path.join(tmp, "src", "App.tix"), "line1\nline2\nline3");
    fs.writeFileSync(path.join(tmp, "package.json"), "{\"name\":\"x\"}\n");
    server = http.createServer((req, res) => {
      const urlObj = new URL(req.url ?? "/", "http://127.0.0.1");
      if (!handleDevErrorEndpoint(req, res, urlObj, tmp, new Map(), undefined, { host: "127.0.0.1", token })) {
        res.writeHead(404);
        res.end();
      }
    });
    server.listen(0, "127.0.0.1");
    port = await listen(server);
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("shows a code frame for a module source file", async () => {
    const res = await rawRequest(port, { path: "/__mix/frame?file=src/App.tix&line=2&col=1" });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).lines.length, 3);
  });

  it("refuses .env, package.json and other non-source files", async () => {
    for (const file of [".env", "package.json", "src/../.env"]) {
      const res = await rawRequest(port, { path: `/__mix/frame?file=${encodeURIComponent(file)}&line=1&col=1` });
      assert.equal(res.status, 403, file);
      assert.ok(!res.body.includes("super-secret"), file);
    }
  });

  it("refuses a rebound Host name and a cross-site request", async () => {
    const rebound = await rawRequest(port, {
      path: "/__mix/frame?file=src/App.tix&line=1&col=1",
      headers: { Host: "attacker.example" }
    });
    assert.equal(rebound.status, 403);
    const crossSite = await rawRequest(port, {
      path: "/__mix/frame?file=src/App.tix&line=1&col=1",
      headers: { "Sec-Fetch-Site": "cross-site" }
    });
    assert.equal(crossSite.status, 403);
    assert.equal(crossSite.headers["access-control-allow-origin"], undefined);
  });

  it("open-in-editor accepts only POST with the server's token", async () => {
    const viaGet = await rawRequest(port, { path: "/__mix/open-in-editor?file=src/App.tix" });
    assert.equal(viaGet.status, 405);
    const body = JSON.stringify({ file: "src/missing.tix", line: 1, column: 1 });
    const noToken = await rawRequest(port, { method: "POST", path: "/__mix/open-in-editor", body, headers: { "Content-Type": "application/json" } });
    assert.equal(noToken.status, 403);
    const wrong = await rawRequest(port, { method: "POST", path: "/__mix/open-in-editor", body, headers: { [DEV_TOKEN_HEADER]: "nope" } });
    assert.equal(wrong.status, 403);
    // With the right token the request reaches the file check (missing file: 404, no editor starts).
    const right = await rawRequest(port, { method: "POST", path: "/__mix/open-in-editor", body, headers: { [DEV_TOKEN_HEADER]: token } });
    assert.equal(right.status, 404);
  });

  it("hands out the token to the same-origin page", async () => {
    const res = await rawRequest(port, { path: "/__mix/token" });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).token, token);
  });
});
