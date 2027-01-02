// csp.target "apache": a static build for Apache hosting gets one .htaccess
// with the 404 page, clean URLs for prerendered routes, cache headers for
// hashed output and the build's Content-Security-Policy. No DOM needed.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeApacheBase, renderApacheHtaccess, writeApacheHtaccessFile } from "../../packages/cli/dist/apache-htaccess.js";
import { buildCspPolicyString, extractInlineCspHashes } from "../../packages/cli/dist/csp.js";
import { validateCspConfig } from "../../packages/cli/dist/config-schema.js";

function manifestFor(html) {
  const { scriptHashes, styleHashes } = extractInlineCspHashes(html);
  return {
    version: "1.0",
    algorithm: "sha256",
    globalScriptHashes: scriptHashes,
    globalStyleHashes: styleHashes,
    globalPolicy: buildCspPolicyString(scriptHashes, styleHashes),
    routes: {}
  };
}

describe("apache .htaccess writer", () => {
  const html = '<html><head><script type="importmap">{"imports":{}}</script><style>.a{color:red}</style></head></html>';

  it("writes the 404 page, rewrites and the CSP with the inline hashes", () => {
    const text = renderApacheHtaccess(manifestFor(html), "/");
    assert.match(text, /^ErrorDocument 404 \/404\.html$/m);
    assert.match(text, /^DirectoryIndex index\.html$/m);
    assert.match(text, /RewriteEngine On/);
    assert.match(text, /RewriteRule \^\(\.\+\?\)\/\?\$ \$1\/index\.html \[L\]/);
    const csp = text.match(/Header always set Content-Security-Policy "([^"]+)"/);
    assert.ok(csp, "the CSP header is set");
    assert.match(csp[1], /script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/);
    assert.match(csp[1], /style-src 'self' 'sha256-[A-Za-z0-9+/=]+'/);
    assert.ok(!csp[1].includes("unsafe-inline"));
    assert.match(text, /X-Content-Type-Options "nosniff"/);
    assert.match(text, /\(assets\|vendor\)/);
  });

  it("honours a base path and the securityHeaders switch", () => {
    const text = renderApacheHtaccess(manifestFor(""), "/portfolio", { securityHeaders: false });
    assert.match(text, /^ErrorDocument 404 \/portfolio\/404\.html$/m);
    assert.match(text, /^\s*RewriteBase \/portfolio\/$/m);
    assert.ok(!text.includes("nosniff"));
    assert.match(text, /Content-Security-Policy/);
  });

  it("refuses a base path that could add a directive or change the rules", () => {
    for (const bad of [
      "/x\nRewriteRule .* https://evil.example/ [R,L]",
      "/x\r\nHeader unset Content-Security-Policy",
      '/x" "expr=true',
      "/x/../y",
      "/x y/",
      "/a#b",
      "/(a|b)/",
      "/x>",
      "/%2e%2e/"
    ]) {
      assert.throws(() => renderApacheHtaccess(manifestFor(""), bad), /Cannot write \.htaccess/, JSON.stringify(bad));
    }
    assert.equal(normalizeApacheBase(""), "/");
    assert.equal(normalizeApacheBase("docs/v1.2"), "/docs/v1.2/");
    const text = renderApacheHtaccess(manifestFor(""), "/v1.2");
    assert.ok(text.includes("m#^/v1\\.2/(assets|vendor)/#"), "dots in the base are escaped in the regex");
    assert.equal(text.split("\n").filter((line) => line.startsWith("ErrorDocument")).length, 1);
  });

  it("writes dist/.htaccess and the config accepts the apache target", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mix-htaccess-"));
    try {
      const file = writeApacheHtaccessFile(dir, manifestFor(html), "/");
      assert.equal(path.basename(file), ".htaccess");
      assert.ok(fs.readFileSync(file, "utf8").includes("ErrorDocument 404"));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    assert.doesNotThrow(() => validateCspConfig({ target: "apache" }, "mix.config.js"));
    assert.throws(() => validateCspConfig({ target: "nginx" }, "mix.config.js"), /apache/);
  });
});
