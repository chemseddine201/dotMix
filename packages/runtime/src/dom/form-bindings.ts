/**
 * @dotmix/runtime/dom/form-bindings — two-way `bind:value` and
 * `bind:checked` helpers.
 */

import { createEffect } from "../core/index.js";

function isEmptyNumber(val: unknown): boolean {
  return val === null || val === undefined || (typeof val === "number" && Number.isNaN(val));
}

/**
 * Binds an element's value to a getter/setter pair.
 *
 * For `<input type="number">` and `type="range"` an empty field is sent as
 * `null` (it used to be sent as 0, which made the field impossible to clear:
 * clearing it wrote "0" straight back). A value equal to what the user is
 * typing (for example "1.50" while the state holds 1.5) is not written back,
 * so the caret and the typed form are left alone.
 */
export function bindValue(
  el: HTMLElement,
  getter: () => unknown,
  setter: (val: unknown) => void
): void {
  const input = el as HTMLInputElement;
  const isInput = el.tagName === "INPUT";
  const inputType = isInput ? input.type : "";
  const isNumeric = inputType === "number" || inputType === "range";

  createEffect(() => {
    const val = getter();
    if (isNumeric) {
      if (isEmptyNumber(val)) {
        if (input.value !== "") input.value = "";
        return;
      }
      const current = input.value;
      if (current !== "" && typeof val === "number" && Number(current) === val) {
        return;
      }
    }
    const str = val === null || val === undefined ? "" : String(val);
    if (input.value !== str) {
      input.value = str;
    }
  });

  const onInput = () => {
    const raw = input.value;
    if (isNumeric) {
      if (raw === "") {
        setter(null);
        return;
      }
      const num = Number(raw);
      setter(Number.isNaN(num) ? raw : num);
    } else {
      setter(raw);
    }
  };

  el.addEventListener("input", onInput);
  el.addEventListener("change", onInput);
}

export function bindChecked(
  el: HTMLElement,
  getter: () => boolean,
  setter: (val: boolean) => void
): void {
  createEffect(() => {
    const checked = Boolean(getter());
    if ((el as HTMLInputElement).checked !== checked) {
      (el as HTMLInputElement).checked = checked;
    }
  });

  const onChange = () => {
    setter((el as HTMLInputElement).checked);
  };

  el.addEventListener("change", onChange);
}
