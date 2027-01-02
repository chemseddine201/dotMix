/**
 * @dotmix/runtime/dom/attributes — Attribute, class, style, two-way binding, event, and ref helpers.
 */

import { DiagnosticCodes } from "../errors.js";
import {
  batch,
  findErrorHandler,
  getCurrentOwner,
  onCleanup,
  reportError,
  reportWarning
} from "../core/index.js";
import {
  formatSrcsetCandidates,
  frozenSet,
  parseSrcsetCandidates,
  setSafeSrcset,
  setSafeUrlAttribute,
  setSafeStyleProperty,
  setTrustedHtml,
  validateSafeUrl
} from "../security/index.js";
import { splitCssDeclarations } from "../security/css-syntax.js";

// Every attribute whose value the browser dereferences as a URL. Values set
// through setAttribute() are scheme-validated (see security/url-policy);
// keep this in sync with the SSR preamble in @dotmix/compiler-ssr. Frozen:
// deleting an entry must not disable validation process-wide.
export const URL_ATTRIBUTES = frozenSet([
  "href",
  "src",
  "action",
  "formaction",
  "xlink:href",
  "poster",
  "cite",
  "data",
  "background",
  "longdesc",
  "manifest",
  "code",
  "codebase",
  "classid",
  "pluginspage",
  "pluginurl",
  "dynsrc",
  "lowsrc",
  "usemap",
  "profile",
  "icon",
  "archive",
  "ping"
]);

/**
 * Inline event-handler content attributes are blocked fail-closed: every `on` + ASCII letters name
 * is treated as a handler, because the platform keeps adding handlers (oncommand,
 * onscrollsnapchange, vendor-prefixed ones) and a list of known names lets each new one through.
 * The few on-prefixed names below are not handlers and stay allowed; names such as `on-custom` or
 * `on:click` never match the pattern. The SSR preamble in @dotmix/compiler-ssr uses the same rule.
 */
const EVENT_HANDLER_NAME = /^on[a-z]+$/;
const INERT_ON_ATTRIBUTES = frozenSet(["once", "online", "onboarding"]);

function isEventHandlerName(lowerName: string): boolean {
  return EVENT_HANDLER_NAME.test(lowerName) && !INERT_ON_ATTRIBUTES.has(lowerName);
}

export const BOOLEAN_ATTRIBUTES = new Set([
  "disabled",
  "readonly",
  "required",
  "checked",
  "selected",
  "hidden",
  "multiple",
  "autofocus",
  "autoplay",
  "controls",
  "loop",
  "muted",
  "novalidate",
  "open",
  "reversed"
]);

/**
 * HTML attribute-name syntax: no whitespace, control characters, quotes, `<`, `>`, `/`, `=` or a
 * backtick. A name outside it can only come from data (a spread key) and is dropped; the SSR
 * preamble in @dotmix/compiler-ssr applies the same rule.
 */
const INVALID_ATTRIBUTE_NAME_CHARACTER = /[\s"'<>/=`]/;

function isValidAttributeName(name: string): boolean {
  if (name.length === 0 || INVALID_ATTRIBUTE_NAME_CHARACTER.test(name)) return false;
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return false;
  }
  return true;
}

interface AttributeClassification {
  readonly invalid: boolean;
  readonly lowerName: string;
  readonly forbidden: boolean;
  readonly isUrl: boolean;
  readonly isBoolean: boolean;
  readonly booleanPropName: string;
}

// Attribute names repeat on every reactive update; classify each distinct
// name once instead of lowercasing/normalizing per setAttribute call.
const classificationCache = new Map<string, AttributeClassification>();
const CLASSIFICATION_CACHE_LIMIT = 1024;

function classifyAttribute(name: string): AttributeClassification {
  const cached = classificationCache.get(name);
  if (cached) return cached;
  const lowerName = name.toLowerCase();
  // A name with whitespace or control characters is invalid and never written, so the forbidden
  // check needs no normalization of its own.
  const classification: AttributeClassification = {
    invalid: !isValidAttributeName(name),
    lowerName,
    forbidden: lowerName === "srcdoc" || isEventHandlerName(lowerName),
    isUrl: URL_ATTRIBUTES.has(lowerName),
    isBoolean: BOOLEAN_ATTRIBUTES.has(lowerName),
    booleanPropName:
      lowerName === "readonly"
        ? "readOnly"
        : lowerName === "novalidate"
          ? "noValidate"
          : lowerName
  };
  if (classificationCache.size >= CLASSIFICATION_CACHE_LIMIT) {
    classificationCache.clear();
  }
  classificationCache.set(name, classification);
  return classification;
}

/**
 * Inline event-handler attributes (`onclick`, `onerror`, ...) and `srcdoc`
 * execute attacker-controlled markup/script when set from a string, so they
 * can never be set through the runtime. Use addEventListener()/on* directives
 * for handlers. Removal (null/false) remains allowed for reactive cleanup.
 * A name that is not a valid HTML attribute name is never written either.
 */
export function isForbiddenAttribute(name: string): boolean {
  const classification = classifyAttribute(name);
  return classification.invalid || classification.forbidden;
}

function warnDroppedAttribute(code: string, name: string, reason: string): void {
  reportWarning(
    code,
    `Dropped attribute "${name}": ${reason}. ` +
      "The attribute was not set; rendering continues."
  );
}

// Two-way form bindings live in ./form-bindings.ts; re-exported here so the
// deep entry "@dotmix/runtime/dom/attributes" keeps exporting them.
export { bindValue, bindChecked } from "./form-bindings.js";

export function setClassName(el: Element, value: unknown): void {
  if (value === null || value === undefined || value === false || value === "") {
    el.removeAttribute("class");
  } else {
    const str = String(value);
    if (el.getAttribute("class") !== str) {
      el.setAttribute("class", str);
    }
  }
}

export function toggleClass(el: Element, className: string, active: unknown): void {
  if (active) {
    el.classList.add(className);
  } else {
    el.classList.remove(className);
  }
}

export function setAttribute(el: Element, name: string, value: unknown): void {
  // HTML attribute names are ASCII case-insensitive: dispatch on the
  // lowercased name so SRCSET/STYLE/ONCLICK cannot bypass the checks below.
  // The original name is still used when writing, preserving SVG casing
  // such as viewBox. Classification is cached per distinct name.
  //
  // Forbidden/unsafe attributes are dropped with a warning, never thrown:
  // one bad attribute from a CMS payload must not abort a spread mid-loop
  // and leave a partial DOM with stale attributes un-removed.
  const classification = classifyAttribute(name);
  const lowerName = classification.lowerName;
  if (classification.invalid) {
    if (value !== null && value !== undefined && value !== false) {
      warnDroppedAttribute(
        DiagnosticCodes.MIX_SEC_HTML_CONTEXT,
        name,
        "the name is not a valid HTML attribute name"
      );
    }
    return;
  }
  if (classification.forbidden) {
    el.removeAttribute(name);
    if (lowerName !== name) el.removeAttribute(lowerName);
    if (value !== null && value !== undefined && value !== false) {
      warnDroppedAttribute(
        DiagnosticCodes.MIX_SEC_HTML_CONTEXT,
        name,
        "inline event handlers and srcdoc must not be set from strings; " +
          "use an event directive instead"
      );
    }
    return;
  }
  if (lowerName === "mix-html") {
    setTrustedHtml(el, value);
    return;
  }
  if (lowerName === "class" || lowerName === "classname") {
    setClassName(el, value);
    return;
  }
  if (lowerName === "srcset" || lowerName === "imagesrcset") {
    if (value === null || value === undefined || value === false) {
      el.removeAttribute(lowerName);
    } else {
      try {
        if (lowerName === "srcset") {
          setSafeSrcset(el, String(value));
        } else {
          const candidates = parseSrcsetCandidates(String(value));
          el.setAttribute(lowerName, formatSrcsetCandidates(candidates));
        }
      } catch {
        el.removeAttribute(lowerName);
        warnDroppedAttribute(
          DiagnosticCodes.MIX_SEC_UNSAFE_URL,
          name,
          "srcset contains an unsafe URL"
        );
      }
    }
    return;
  }
  if (classification.isUrl) {
    if (value === null || value === undefined || value === false) {
      el.removeAttribute(name);
    } else {
      try {
        if (lowerName === "ping") {
          // ping is a space-separated URL list: validate every entry.
          const urls = String(value).split(/\s+/).filter(Boolean);
          for (const url of urls) validateSafeUrl(url);
          el.setAttribute(name, urls.join(" "));
        } else {
          setSafeUrlAttribute(el, name, String(value));
        }
      } catch {
        el.removeAttribute(name);
        if (lowerName !== name) el.removeAttribute(lowerName);
        warnDroppedAttribute(
          DiagnosticCodes.MIX_SEC_UNSAFE_URL,
          name,
          `unsafe URL "${String(value)}" rejected by security policy`
        );
      }
    }
    return;
  }
  if (lowerName === "style") {
    const htmlEl = el as HTMLElement;
    if (value === null || value === undefined || value === false || value === "") {
      htmlEl.removeAttribute("style");
      return;
    }
    if (typeof value === "object") {
      // Per-property drop-and-warn: one unsafe declaration must not abort
      // the rest of the style object (or the surrounding spread).
      for (const [prop, styleValue] of Object.entries(
        value as Record<string, string | number | null | undefined>
      )) {
        try {
          setSafeStyleProperty(htmlEl, prop, styleValue);
        } catch {
          warnDroppedAttribute(
            DiagnosticCodes.MIX_SEC_CSS_PROPERTY,
            `style.${prop}`,
            "unsafe or malformed style value"
          );
        }
      }
      return;
    }
    if (typeof value === "string") {
      // Split on the `;` that end declarations only: a `;` inside a quoted
      // string or url(data:...;base64,...) belongs to the value.
      const declarations = splitCssDeclarations(value);
      if (declarations === null) {
        warnDroppedAttribute(
          DiagnosticCodes.MIX_SEC_CSS_PROPERTY,
          "style",
          "the style string has an unterminated string or url()"
        );
        return;
      }
      for (const declaration of declarations) {
        const colonIdx = declaration.indexOf(":");
        if (colonIdx === -1) {
          warnDroppedAttribute(
            DiagnosticCodes.MIX_SEC_CSS_PROPERTY,
            "style",
            `malformed style declaration "${declaration}"`
          );
          continue;
        }
        const prop = declaration.slice(0, colonIdx).trim();
        const val = declaration.slice(colonIdx + 1).trim();
        try {
          setSafeStyleProperty(htmlEl, prop, val);
        } catch {
          warnDroppedAttribute(
            DiagnosticCodes.MIX_SEC_CSS_PROPERTY,
            `style.${prop}`,
            "unsafe or malformed style value"
          );
        }
      }
      return;
    }
  }
  if (lowerName.startsWith("style:")) {
    const prop = name.slice("style:".length);
    try {
      setSafeStyleProperty(
        el as HTMLElement,
        prop,
        value === null || value === undefined || value === false ? null : String(value)
      );
    } catch {
      warnDroppedAttribute(
        DiagnosticCodes.MIX_SEC_CSS_PROPERTY,
        name,
        "unsafe or malformed style value"
      );
    }
    return;
  }
  if (lowerName.startsWith("class:")) {
    const cls = name.slice("class:".length);
    toggleClass(el, cls, value);
    return;
  }
  if (lowerName === "value" && "value" in el) {
    const nextVal = value === null || value === undefined ? "" : String(value);
    if ((el as HTMLInputElement).value !== nextVal) {
      (el as HTMLInputElement).value = nextVal;
    }
    if (value === null || value === undefined) {
      el.removeAttribute("value");
    } else {
      el.setAttribute("value", nextVal);
    }
    return;
  }
  if (classification.isBoolean) {
    // HTML boolean attributes: presence means true, so a valueless attribute (compiled to "") is enabled.
    const isEnabled = value === "" || Boolean(value);
    const propName = classification.booleanPropName;
    if (propName in el) {
      try {
        (el as unknown as Record<string, unknown>)[propName] = isEnabled;
      } catch {
        // Ignore read-only DOM properties
      }
    }
    if (isEnabled) {
      el.setAttribute(name, "");
    } else {
      el.removeAttribute(name);
    }
    return;
  }
  if (value === null || value === undefined || value === false) {
    el.removeAttribute(name);
  } else if (value === true) {
    el.setAttribute(name, "");
  } else {
    const str = String(value);
    if (el.getAttribute(name) !== str) {
      el.setAttribute(name, str);
    }
  }
}

export function addEventListener(
  el: EventTarget,
  eventName: string,
  handler: EventListener
): () => void {
  const owner = getCurrentOwner();
  const wrapped: EventListener = function (this: unknown, ev: Event) {
    try {
      // One event is one update: signal writes made by the handler are
      // flushed together, so effects run once and never see intermediate
      // states.
      const res = batch(() => (handler as (this: unknown, e: Event) => unknown).call(this, ev));
      if (res && typeof (res as Promise<unknown>).catch === "function") {
        (res as Promise<unknown>).catch((err: unknown) => {
          const eh = findErrorHandler(owner);
          if (eh) {
            eh(err);
            return;
          }
          reportError(err, { source: "event" }, owner);
        });
      }
    } catch (err) {
      const eh = findErrorHandler(owner);
      if (eh) {
        eh(err);
        return;
      }
      reportError(err, { source: "event" }, owner);
      throw err;
    }
  };
  el.addEventListener(eventName, wrapped);
  const cleanup = (): void => {
    el.removeEventListener(eventName, wrapped);
  };
  if (owner) {
    onCleanup(cleanup);
  }
  return cleanup;
}

export function bindRef<T extends Element>(
  el: T,
  target: ((node: T | null) => void) | { current: T | null } | null | undefined
): void {
  if (!target) return;
  if (typeof target === "function") {
    target(el);
    if (getCurrentOwner()) {
      onCleanup(() => target(null));
    }
  } else if (typeof target === "object" && "current" in target) {
    target.current = el;
    if (getCurrentOwner()) {
      onCleanup(() => {
        if (target.current === el) {
          target.current = null;
        }
      });
    }
  }
}
