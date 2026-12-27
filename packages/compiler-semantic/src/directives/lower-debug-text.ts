/**
 * @dotmix/compiler-semantic/directives/lower-debug-text — Lowering of the debug-and-text directive components: Dump, Verbatim.
 */

import {
  createDirectiveNode,
  type ComponentCallNode,
  type DumpNode,
  type TemplateNode,
  type VerbatimNode
} from "@dotmix/ast";
import { type Diagnostic } from "@dotmix/diagnostics";
import { requireAttrExpression } from "./directive-component-reader.js";

export function lowerDebugTextDirectiveComponent(
  node: ComponentCallNode,
  importedName: string,
  diagnostics: Diagnostic[]
): TemplateNode | null {
  switch (importedName) {
    case "Dump": {
      const valSlice = requireAttrExpression(node, diagnostics, "Dump", "value");
      if (!valSlice) return node;
      return createDirectiveNode<DumpNode>({
        type: "Dump",
        form: "component",
        value: valSlice.expression,
        rawValue: valSlice.raw,
        span: node.span
      });
    }

    case "Verbatim": {
      const textContent = node.children
        .map((child) => (child.type === "Text" ? child.value : ""))
        .join("");
      return createDirectiveNode<VerbatimNode>({
        type: "Verbatim",
        form: "component",
        content: textContent,
        span: node.span
      });
    }

    default:
      return null;
  }
}
