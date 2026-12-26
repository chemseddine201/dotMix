/**
 * @dotmix/compiler-semantic/directives/lower-layouts — Lowering of the layouts-and-stacks directive components: Section, HasSection, SectionMissing, Yield, Push, Prepend, Stack, Head, and Partial, which shares the named-section lowering.
 */

import {
  createDirectiveNode,
  createDirectiveSubNode,
  deepFreeze,
  type ComponentCallNode,
  type HasSectionNode,
  type HeadChildEntry,
  type HeadGroupNode,
  type PartialNode,
  type SectionMissingNode,
  type SectionNode,
  type StackNode,
  type StackPushNode,
  type TemplateNode,
  type YieldNode
} from "@dotmix/ast";
import { DiagnosticCodes, type Diagnostic } from "@dotmix/diagnostics";
import {
  extractAttrExpression,
  extractPropAsTemplateNodes,
  findAttr,
  isNonWhitespaceText,
  pushDirectiveError,
  type ImportedDirectiveTarget
} from "./directive-component-reader.js";

export function lowerLayoutsDirectiveComponent(
  node: ComponentCallNode,
  importedName: string,
  lookup: ReadonlyMap<string, ImportedDirectiveTarget>,
  diagnostics: Diagnostic[],
  lowerList: (list: readonly TemplateNode[]) => readonly TemplateNode[]
): TemplateNode | null {
  switch (importedName) {
    case "Section":
    case "HasSection":
    case "SectionMissing":
    case "Partial": {
      const nameSlice = extractAttrExpression(findAttr(node, "name"), node.span);
      if (!nameSlice) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, `'<${importedName}>' requires a 'name' prop.`, node.span);
        return node;
      }
      const nodeType =
        importedName === "Section"
          ? "Section"
          : importedName === "HasSection"
            ? "HasSection"
            : importedName === "SectionMissing"
              ? "SectionMissing"
              : "Partial";
      return createDirectiveNode<SectionNode | HasSectionNode | SectionMissingNode | PartialNode>({
        type: nodeType,
        form: "component",
        name: nameSlice.expression,
        rawName: nameSlice.raw,
        children: lowerList(node.children),
        span: node.span
      });
    }

    case "Yield": {
      const nameSlice = extractAttrExpression(findAttr(node, "name"), node.span);
      if (!nameSlice) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'<Yield>' requires a 'name' prop.", node.span);
        return node;
      }
      const fallbackProp = extractPropAsTemplateNodes(findAttr(node, "fallback"));
      const fallbackNodes = fallbackProp ? lowerList(fallbackProp.nodes) : lowerList(node.children);
      return createDirectiveNode<YieldNode>({
        type: "Yield",
        form: "component",
        name: nameSlice.expression,
        rawName: nameSlice.raw,
        fallback: fallbackNodes,
        span: node.span
      });
    }

    case "Push":
    case "Prepend": {
      const toSlice = extractAttrExpression(findAttr(node, "to"), node.span);
      if (!toSlice) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, `'<${importedName}>' requires a 'to' prop.`, node.span);
        return node;
      }
      const onceSlice = extractAttrExpression(findAttr(node, "once"), node.span);
      return createDirectiveNode<StackPushNode>({
        type: "StackPush",
        form: "component",
        operation: importedName === "Prepend" ? "prepend" : "push",
        target: toSlice.expression,
        rawTarget: toSlice.raw,
        onceId: onceSlice ? onceSlice.expression : null,
        rawOnceId: onceSlice ? onceSlice.raw : null,
        children: lowerList(node.children),
        span: node.span
      });
    }

    case "Stack": {
      const nameSlice = extractAttrExpression(findAttr(node, "name"), node.span);
      if (!nameSlice) {
        pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'<Stack>' requires a 'name' prop.", node.span);
        return node;
      }
      return createDirectiveNode<StackNode>({
        type: "Stack",
        form: "component",
        name: nameSlice.expression,
        rawName: nameSlice.raw,
        span: node.span
      });
    }

    case "Head": {
      const entries: HeadChildEntry[] = [];
      for (const child of node.children) {
        if (!isNonWhitespaceText(child)) continue;
        if (child.type !== "ComponentCall") {
          pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, "'<Head>' may only contain <Title>, <Meta>, and <Link> children.", child.span);
          continue;
        }
        const resolved = lookup.get(child.name);
        if (!resolved?.branch || resolved.branch.parentId !== "head") {
          pushDirectiveError(diagnostics, DiagnosticCodes.MIX_ERR_PARSE_SYNTAX, `Unexpected child '<${child.name}>' inside '<Head>'.`, child.span);
          continue;
        }
        const tagName = resolved.importedName.toLowerCase() as "title" | "meta" | "link";
        entries.push(
          createDirectiveSubNode<HeadChildEntry>({
            tag: tagName,
            attributes: child.attributes,
            children: lowerList(child.children),
            span: child.span
          })
        );
      }
      return createDirectiveNode<HeadGroupNode>({
        type: "HeadGroup",
        form: "component",
        entries: deepFreeze(entries),
        children: deepFreeze(
          entries.map((entry) =>
            deepFreeze({
              type: "Element" as const,
              tag: entry.tag,
              attributes: entry.attributes,
              children: entry.children,
              selfClosing: entry.tag !== "title",
              span: entry.span
            })
          )
        ),
        span: node.span
      });
    }

    default:
      return null;
  }
}
