/* global console */
// Minimal element stand-ins for runtime unit tests that exercise dotMix logic
// (attribute routing, style parsing, form bindings) without a DOM library.
// They record what the runtime asks the DOM to do; they do not emulate
// browser parsing.

export function fakeStyle() {
  const props = new Map();
  return {
    props,
    setProperty(name, value) {
      props.set(name, value);
    },
    removeProperty(name) {
      props.delete(name);
    },
    getPropertyValue(name) {
      return props.get(name) ?? "";
    }
  };
}

export function fakeElement(tagName = "DIV") {
  const attrs = new Map();
  return {
    tagName,
    attrs,
    style: fakeStyle(),
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    hasAttribute(name) {
      return attrs.has(name);
    },
    addEventListener() {},
    removeEventListener() {}
  };
}

export function fakeInput(type) {
  const listeners = new Map();
  const el = fakeElement("INPUT");
  el.type = type;
  el.value = "";
  el.writes = 0;
  let current = "";
  Object.defineProperty(el, "value", {
    get() {
      return current;
    },
    set(v) {
      el.writes++;
      current = String(v);
    }
  });
  el.addEventListener = (name, fn) => {
    listeners.set(name, [...(listeners.get(name) ?? []), fn]);
  };
  // Simulates the user changing the field: the browser updates value, then fires input.
  el.type_ = (text) => {
    current = text;
    for (const fn of listeners.get("input") ?? []) fn();
  };
  return el;
}

export function captureWarnings(fn) {
  const warnings = [];
  const original = console.warn;
  console.warn = (msg) => warnings.push(String(msg));
  try {
    fn();
  } finally {
    console.warn = original;
  }
  return warnings;
}
