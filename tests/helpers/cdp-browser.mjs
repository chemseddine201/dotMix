/* global WebSocket, setTimeout, clearTimeout, setInterval, clearInterval, AbortSignal, document, fetch */
/**
 * Zero-dependency Chrome DevTools Protocol (CDP) client for real-browser testing.
 * Uses Node 22 built-in fetch and WebSocket to control an installed Chromium-based browser.
 */

import { spawn, spawnSync } from "node:child_process";
import process from "node:process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { findInstalledBrowser } from "../../node_modules/@dotmix/cli/dist/browser/detector.js";
import { browserSkip } from "./browser-requirement.mjs";

/** The browser found the same way `mix test --browser` finds it (MIX_BROWSER_PATH, then the platform's usual install paths). */
export const installedBrowserPath = findInstalledBrowser();

/**
 * `skip` option for suites that need a real browser: a reason when none is installed, otherwise false.
 * With MIX_REQUIRE_BROWSER=1 a missing browser throws instead (see browser-requirement.mjs).
 */
export const browserSkipReason = browserSkip(
  installedBrowserPath,
  "no Chromium-based browser installed (set MIX_BROWSER_PATH to run this suite)"
);

export class CdpPage {
  constructor(browser, pageInfo, ws) {
    this.browser = browser;
    this.pageInfo = pageInfo;
    this.targetId = pageInfo.id;
    this.ws = ws;
    this._msgId = 1;
    this._callbacks = new Map();
    this._loadCallbacks = new Set();
    this.consoleErrors = [];
    this.consoleMessages = [];

    this.ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.id && this._callbacks.has(msg.id)) {
          const cb = this._callbacks.get(msg.id);
          this._callbacks.delete(msg.id);
          cb(msg);
        }
        if (msg.method === "Page.loadEventFired") {
          for (const cb of this._loadCallbacks) {
            cb();
          }
          this._loadCallbacks.clear();
        }
        if (msg.method === "Runtime.exceptionThrown") {
          const desc =
            msg.params?.exceptionDetails?.exception?.description ||
            msg.params?.exceptionDetails?.text ||
            "Unknown runtime exception";
          this.consoleErrors.push(desc);
        }
        if (msg.method === "Runtime.consoleAPICalled") {
          const type = msg.params?.type;
          const text = (msg.params?.args || [])
            .map((arg) => (arg.value !== undefined ? String(arg.value) : arg.description || ""))
            .join(" ");
          this.consoleMessages.push({ type, text });
          if (type === "error") {
            this.consoleErrors.push(text);
          }
        }
      } catch {
        // ignore malformed messages
      }
    };
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (this.ws.readyState !== WebSocket.OPEN) {
        return reject(new Error("WebSocket is not open"));
      }
      const id = this._msgId++;
      this._callbacks.set(id, resolve);
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async goto(url, { waitUntil = "load", timeout = 10000 } = {}) {
    const loadPromise = new Promise((resolve) => {
      this._loadCallbacks.add(resolve);
    });
    const timer = setTimeout(() => {
      this._loadCallbacks.delete(loadPromise);
    }, timeout);

    await this.send("Page.navigate", { url });
    if (waitUntil === "load") {
      await Promise.race([
        loadPromise,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`Timeout waiting for page load: ${url}`)), timeout)
        )
      ]);
    }
    clearTimeout(timer);
  }

  async evaluate(exprOrFn, ...args) {
    let expression;
    if (typeof exprOrFn === "function") {
      const serializedArgs = args.map((a) => JSON.stringify(a)).join(", ");
      expression = `(${exprOrFn.toString()})(${serializedArgs})`;
    } else {
      expression = String(exprOrFn);
    }

    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true
    });

    if (res.error) {
      throw new Error(`CDP Runtime.evaluate protocol error: ${res.error.message}`);
    }
    if (res.result?.exceptionDetails) {
      const details = res.result.exceptionDetails;
      const msg = details.exception?.description || details.text || "Evaluation error";
      throw new Error(`CDP evaluate exception: ${msg}`);
    }
    return res.result?.result?.value;
  }

  async waitForCondition(fn, { timeout = 10000, interval = 50 } = {}, ...args) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try {
        const val = await this.evaluate(fn, ...args);
        if (val) return val;
      } catch {
        // Condition might throw if elements are mid-transition; retry
      }
      await new Promise((r) => setTimeout(r, interval));
    }
    throw new Error(`Timeout after ${timeout}ms waiting for condition: ${fn.toString()}`);
  }

  async waitForSelector(selector, { timeout = 10000 } = {}) {
    return this.waitForCondition(
      (sel) => {
        const el = document.querySelector(sel);
        return el !== null;
      },
      { timeout },
      selector
    );
  }

  async getText(selector) {
    return this.evaluate((sel) => {
      const el = document.querySelector(sel);
      return el ? el.textContent : null;
    }, selector);
  }

  async click(selector) {
    return this.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) throw new Error("Element not found for click: " + sel);
      el.click();
    }, selector);
  }

  getConsoleErrors() {
    return [...this.consoleErrors];
  }

  clearConsoleErrors() {
    this.consoleErrors.length = 0;
  }

  async close() {
    try {
      this.ws.close();
      await fetch(`http://127.0.0.1:${this.browser.port}/json/close/${this.targetId}`);
    } catch {
      // ignore
    }
  }
}

export class CdpBrowser {
  constructor(proc, port, userDataDir) {
    this.proc = proc;
    this.port = port;
    this.userDataDir = userDataDir;
    this.pages = new Set();
  }

  async newPage() {
    const newRes = await fetch(`http://127.0.0.1:${this.port}/json/new`, { method: "PUT" });
    const pageInfo = await newRes.json();
    const ws = new WebSocket(pageInfo.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = reject;
    });

    const page = new CdpPage(this, pageInfo, ws);
    await page.send("Page.enable");
    await page.send("Runtime.enable");
    this.pages.add(page);
    return page;
  }

  async close() {
    for (const page of this.pages) {
      await page.close();
    }
    this.pages.clear();
    killProcessTree(this.proc);
    await new Promise((r) => setTimeout(r, 150));
    try {
      if (this.userDataDir && fs.existsSync(this.userDataDir)) {
        fs.rmSync(this.userDataDir, { recursive: true, force: true });
      }
    } catch {
      // ignore cleanup errors
    }
  }
}

const LAUNCH_ATTEMPTS = 3;
const LAUNCH_TIMEOUT_MS = 30000;

function killProcessTree(proc) {
  if (!proc || proc.killed || proc.exitCode !== null) return;
  if (process.platform === "win32" && proc.pid) {
    // Chrome spawns child processes; killing only the launcher leaves them
    // holding the profile directory and the debugging port.
    spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    proc.kill("SIGKILL");
  }
}

async function waitForCdpReady(port, deadline) {
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
        signal: AbortSignal.timeout(2000)
      });
      if (res.ok) return true;
    } catch {
      // Port announced but HTTP endpoint not accepting yet; keep polling.
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

async function launchOnce(chromePath, options) {
  const ownProfile = !options.userDataDir;
  const userDataDir =
    options.userDataDir || fs.mkdtempSync(path.join(os.tmpdir(), "cdp-browser-"));
  // A stale DevToolsActivePort from a previous run on a reused profile would
  // hand us a dead port; the file is regenerated by this launch.
  try {
    fs.rmSync(path.join(userDataDir, "DevToolsActivePort"), { force: true });
  } catch {
    // ignore
  }

  const args = [
    "--remote-debugging-port=0",
    "--remote-debugging-address=127.0.0.1",
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-dev-shm-usage",
    "--disable-default-apps",
    "--no-first-run",
    "--mute-audio",
    `--user-data-dir=${userDataDir}`,
    ...(options.args || []),
    "about:blank"
  ];

  const proc = spawn(chromePath, args, {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true
  });
  proc.stdout.resume();

  const deadline = Date.now() + LAUNCH_TIMEOUT_MS;
  try {
    const port = await new Promise((resolve, reject) => {
      let settled = false;
      let output = "";
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(poll);
        proc.stderr.off("data", onData);
        fn(value);
      };
      const timer = setTimeout(() => {
        finish(
          reject,
          new Error(
            `Timeout waiting for Chrome CDP port after ${LAUNCH_TIMEOUT_MS}ms. Chrome stderr tail:\n${output.slice(-2000)}`
          )
        );
      }, LAUNCH_TIMEOUT_MS);
      const onData = (data) => {
        output += data.toString();
        const match = output.match(/DevTools listening on ws:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)\//);
        if (match) finish(resolve, parseInt(match[1], 10));
      };
      // DevToolsActivePort is written as soon as the debugging server binds;
      // polling it covers builds that do not print the listening line.
      const poll = setInterval(() => {
        try {
          const first = fs
            .readFileSync(path.join(userDataDir, "DevToolsActivePort"), "utf-8")
            .split("\n")[0]
            .trim();
          const found = parseInt(first, 10);
          if (Number.isInteger(found) && found > 0) finish(resolve, found);
        } catch {
          // Not written yet.
        }
      }, 100);
      proc.stderr.on("data", onData);
      proc.on("error", (err) => finish(reject, err));
      proc.on("exit", (code) =>
        finish(reject, new Error(`Chrome exited early with code ${code}. Chrome stderr tail:\n${output.slice(-2000)}`))
      );
    });

    if (!(await waitForCdpReady(port, deadline))) {
      throw new Error(`Chrome CDP port ${port} announced but /json/version never became ready`);
    }
    return new CdpBrowser(proc, port, userDataDir);
  } catch (err) {
    killProcessTree(proc);
    if (ownProfile) {
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
    throw err;
  }
}

export async function launchBrowser(options = {}) {
  const chromePath = options.executablePath || installedBrowserPath;
  if (!chromePath || !fs.existsSync(chromePath)) {
    throw new Error("No Chromium-based browser found. Install Chrome, Edge or Chromium, or set MIX_BROWSER_PATH.");
  }
  // Shared CI runners start Chrome slowly under parallel test load; a single
  // 15s stderr-only wait flakes there. Retry with a fresh profile instead of
  // weakening any test that needs the browser.
  let lastError;
  for (let attempt = 1; attempt <= LAUNCH_ATTEMPTS; attempt++) {
    try {
      return await launchOnce(chromePath, options);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}
