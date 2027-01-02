/**
 * @dotmix/permissions — Compiled <CanAny> helper.
 */

import { createMemo } from "@dotmix/runtime/core";
import { createConditional } from "@dotmix/runtime/dom";
import { useAbility } from "./context.js";
import type { Action } from "./types.js";

export function __mixCanAny(
  parent: Node,
  actions: () => readonly Action[],
  subject: () => unknown,
  field: string | undefined,
  renderAllowed: () => Node | readonly Node[],
  elseRender?: (() => Node | readonly Node[]) | null,
  anchor?: Node | null
): Comment {
  const ability = useAbility();
  const allowedMemo = createMemo(() => {
    const actionList = actions();
    const target = (subject() ?? "all") as object;
    for (let i = 0; i < actionList.length; i++) {
      if (ability.can(actionList[i]!, target, field)) return true;
    }
    return false;
  });
  return createConditional(parent, [{ condition: allowedMemo, render: renderAllowed }], elseRender, anchor);
}
