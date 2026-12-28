/**
 * @dotmix/compiler-ssr/escape — HTML escaping, state serialization, and inline SSR runtime preamble.
 */

export function escapeHtml(val: unknown): string {
  if (val === null || val === undefined) return "";
  const resolved = typeof val === "function" ? (val as () => unknown)() : val;
  if (resolved === null || resolved === undefined) return "";
  const str = String(resolved);
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function serializeState(data: unknown): string {
  const json = JSON.stringify(data);
  return json
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function escapeJson(value: unknown, space?: number): string {
  const json = JSON.stringify(value, null, space) ?? "null";
  return json
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * Inline helpers every server-rendered module carries. The URL policy below mirrors the client
 * runtime's @dotmix/runtime security/url-policy (scheme allowlist, data:image types, the
 * URL_ATTRIBUTES set and srcset candidates); tests/ssr/ssr-security-parity.test.mjs checks the two
 * against each other. Where the client throws, the server writes about:blank (or omits srcset).
 */
export const SSR_RUNTIME_PREAMBLE = `function __ssrHtmlString(val, label) {
  if (typeof val !== "string") throw Object.assign(new Error("[MIX_ERR_INVALID_PROP_TYPE] " + label + " returned a non-string result (" + (Array.isArray(val) ? "array" : typeof val) + ") in SSR render; an HTML string is required."), { name: "MixError", code: "MIX_ERR_INVALID_PROP_TYPE" });
  return val;
}
function __escapeHtml(val) {
  if (val === null || val === undefined) return "";
  const resolved = typeof val === "function" ? val() : val;
  if (resolved === null || resolved === undefined) return "";
  return String(resolved).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
const __SSR_URL_ATTRIBUTES = new Set(["href", "src", "action", "formaction", "xlink:href", "poster", "cite", "data", "background", "longdesc", "manifest", "code", "codebase", "classid", "pluginspage", "pluginurl", "dynsrc", "lowsrc", "usemap", "profile", "icon", "archive", "ping"]);
const __SSR_EVENT_HANDLER_ATTRIBUTES = new Set([
  "onabort", "onactivate", "onafterprint", "onanimationcancel", "onanimationend", "onanimationiteration",
  "onanimationstart", "onauxclick", "onbeforeinput", "onbeforematch", "onbeforeprint", "onbeforetoggle",
  "onbeforeunload", "onbeforexrselect", "onbegin", "onblur", "oncancel", "oncanplay",
  "oncanplaythrough", "onchange", "onclick", "onclose", "oncontentvisibilityautostatechange", "oncontextlost",
  "oncontextmenu", "oncontextrestored", "oncopy", "oncuechange", "oncut", "ondblclick",
  "ondrag", "ondragend", "ondragenter", "ondragleave", "ondragover", "ondragstart",
  "ondrop", "ondurationchange", "onemptied", "onend", "onended", "onerror",
  "onfocus", "onfocusin", "onfocusout", "onformchange", "onformdata", "onforminput",
  "ongamepadconnected", "ongamepaddisconnected", "ongotpointercapture", "onhashchange", "oninput", "oninvalid",
  "onkeydown", "onkeypress", "onkeyup", "onlanguagechange", "onload", "onloadeddata",
  "onloadedmetadata", "onloadstart", "onlostpointercapture", "onmessage", "onmessageerror", "onmousedown",
  "onmouseenter", "onmouseleave", "onmousemove", "onmouseout", "onmouseover", "onmouseup",
  "onmousewheel", "onoffline", "ononline", "onpagehide", "onpageshow", "onpaste",
  "onpause", "onplay", "onplaying", "onpointercancel", "onpointerdown", "onpointerenter",
  "onpointerleave", "onpointermove", "onpointerout", "onpointerover", "onpointerrawupdate", "onpointerup",
  "onpopstate", "onprogress", "onratechange", "onreadystatechange", "onrepeat", "onreset",
  "onresize", "onscroll", "onscrollend", "onsearch", "onsecuritypolicyviolation", "onseeked",
  "onseeking", "onselect", "onshow", "onslotchange", "onstalled", "onstorage",
  "onsubmit", "onsuspend", "ontimeupdate", "ontoggle", "ontouchcancel", "ontouchend",
  "ontouchmove", "ontouchstart", "ontransitioncancel", "ontransitionend", "ontransitionrun", "ontransitionstart",
  "onunload", "onvolumechange", "onwaiting", "onwheel", "onzoom"
]);
const __SSR_SAFE_SCHEMES = new Set(["http:", "https:", "mailto:", "tel:", "blob:"]);
const __SSR_SAFE_DATA_IMAGE = /^data:image\\/(?:png|jpeg|jpg|gif|webp|avif|bmp|x-icon)(?:;[a-zA-Z0-9=._+-]+)*,/i;
function __isSafeUrl(raw) {
  const url = String(raw).replace(/[\\x00-\\x20\\x7f]/g, "");
  if (url.length === 0) return true;
  if ((url[0] === "/" || url[0] === "\\\\") && (url[1] === "/" || url[1] === "\\\\")) return false;
  if (/^(?:\\/|\\.\\.?\\/|\\?|#)/.test(url)) return true;
  const colon = url.indexOf(":");
  if (colon === -1 || /[\\\\\\/?#]/.test(url.slice(0, colon))) return true;
  const scheme = url.slice(0, colon + 1).toLowerCase();
  if (__SSR_SAFE_SCHEMES.has(scheme)) return true;
  return scheme === "data:" && __SSR_SAFE_DATA_IMAGE.test(url);
}
function __isSafeSrcset(raw) {
  const input = String(raw);
  let pos = 0;
  while (pos < input.length) {
    while (pos < input.length && /[ \\t\\n\\r\\f,]/.test(input[pos])) pos++;
    const start = pos;
    while (pos < input.length && !/[ \\t\\n\\r\\f]/.test(input[pos])) pos++;
    let url = input.slice(start, pos);
    let trailingComma = false;
    while (url.endsWith(",")) { url = url.slice(0, -1); trailingComma = true; }
    if (url.length > 0 && !__isSafeUrl(url)) return false;
    if (trailingComma) continue;
    let inParens = false;
    while (pos < input.length) {
      const ch = input[pos++];
      if (inParens) { if (ch === ")") inParens = false; }
      else if (ch === "(") inParens = true;
      else if (ch === ",") break;
    }
  }
  return true;
}
const __SSR_ATTR_NAME = /^[^\\s"'<>\\/=\`\\x00-\\x1f\\x7f-\\x9f]+$/;
function __escapeAttr(name, val) {
  if (!__SSR_ATTR_NAME.test(name)) return "";
  const resolved = typeof val === "function" ? val() : val;
  if (resolved === null || resolved === undefined || resolved === false) return "";
  const lowerName = String(name).toLowerCase().replace(/[\\x00-\\x20\\x7f]/g, "");
  if (lowerName === "srcdoc" || __SSR_EVENT_HANDLER_ATTRIBUTES.has(lowerName)) return "";
  if (resolved === true) return " " + name;
  const str = String(resolved);
  if ((lowerName === "srcset" || lowerName === "imagesrcset") && !__isSafeSrcset(str)) return "";
  if (lowerName === "ping" && str.split(/\\s+/).filter(Boolean).some((url) => !__isSafeUrl(url))) return ' ' + name + '="about:blank"';
  if (__SSR_URL_ATTRIBUTES.has(lowerName) && !__isSafeUrl(str)) return ' ' + name + '="about:blank"';
  return ' ' + name + '="' + __escapeHtml(str) + '"';
}`;

export function buildSsrImplicitPrimitives(
  imports: ReadonlyMap<string, string> | undefined,
  bindings: ReadonlyMap<string, unknown> | undefined
): string {
  const hasBinding = (name: string): boolean =>
    Boolean((imports && imports.has(name)) || (bindings && bindings.has(name)));
  const lines: string[] = [];
  if (!hasBinding("signal")) {
    lines.push(
      '    const signal = (init) => { let v = init; const g = () => v; g.set = (n) => { v = typeof n === "function" ? n(v) : n; }; g.update = (fn) => { v = fn(v); }; g.peek = () => v; return g; };'
    );
  }
  if (!hasBinding("computed")) {
    lines.push("    const computed = (fn) => () => fn();");
  }
  if (!hasBinding("createEffect")) {
    lines.push("    const createEffect = () => {};");
  }
  if (!hasBinding("onCleanup")) {
    lines.push("    const onCleanup = () => {};");
  }
  if (!hasBinding("onMount")) {
    lines.push("    const onMount = () => {};");
  }
  if (!hasBinding("batch")) {
    lines.push('    const batch = (fn) => (typeof fn === "function" ? fn() : undefined);');
  }
  if (!hasBinding("createRef")) {
    lines.push("    const createRef = (v = null) => ({ current: v });");
  }
  return lines.length > 0 ? lines.join("\n") + "\n" : "";
}
