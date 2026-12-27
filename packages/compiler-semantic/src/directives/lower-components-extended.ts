/**
 * @dotmix/compiler-semantic/directives/lower-components-extended — Lowering of the context, forms, layouts, stacks, composition, render-control, server and debug directive components.
 *
 * Each family is lowered in its own module; this function tries them in turn. A family returns null
 * for a component name it does not own, and every name belongs to exactly one family.
 */

import type { ComponentCallNode, TemplateNode } from "@dotmix/ast";
import type { Diagnostic } from "@dotmix/diagnostics";
import type { ImportedDirectiveTarget } from "./directive-component-reader.js";
import { lowerEnvironmentDirectiveComponent } from "./lower-environment.js";
import { lowerFormsDirectiveComponent } from "./lower-forms.js";
import { lowerLayoutsDirectiveComponent } from "./lower-layouts.js";
import { lowerCompositionDirectiveComponent } from "./lower-composition.js";
import { lowerRenderControlDirectiveComponent } from "./lower-render-control.js";
import { lowerServerRenderingDirectiveComponent } from "./lower-server-rendering.js";
import { lowerDebugTextDirectiveComponent } from "./lower-debug-text.js";

export function lowerExtendedDirectiveComponent(
  node: ComponentCallNode,
  importedName: string,
  lookup: ReadonlyMap<string, ImportedDirectiveTarget>,
  diagnostics: Diagnostic[],
  lowerList: (list: readonly TemplateNode[]) => readonly TemplateNode[]
): TemplateNode | null {
  return (
    lowerEnvironmentDirectiveComponent(node, importedName, lookup, diagnostics, lowerList) ??
    lowerFormsDirectiveComponent(node, importedName, diagnostics, lowerList) ??
    lowerLayoutsDirectiveComponent(node, importedName, lookup, diagnostics, lowerList) ??
    lowerCompositionDirectiveComponent(node, importedName, lookup, diagnostics, lowerList) ??
    lowerRenderControlDirectiveComponent(node, importedName, lookup, diagnostics, lowerList) ??
    lowerServerRenderingDirectiveComponent(node, importedName, lookup, diagnostics, lowerList) ??
    lowerDebugTextDirectiveComponent(node, importedName, diagnostics)
  );
}
