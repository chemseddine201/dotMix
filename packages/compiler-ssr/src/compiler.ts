/**
 * @dotmix/compiler-ssr/compiler — Ahead-of-Time Server-Side Rendering Compiler (`compileToSsr`).
 */

import {
  HTML_VOID_ELEMENTS,
  SVG_ELEMENTS,
  type ComponentNode,
  type TemplateNode,
  type ElementNode,
  type TextNode,
  type InterpolationNode,
  type IfBlockNode,
  type EachBlockNode,
  type SlotOutletNode,
  type ComponentCallNode,
  type DynamicElementNode,
  type AwaitBlockNode,
  type AttributeNode,
  type DynamicAttributeNode,
  type BindBindingNode,
  type ESTreeNode,
  type HydrateNode,
  type HydrateWhen,
} from "@dotmix/ast";
import type { ComponentDescriptor, ScriptLineMapping, SourceMapV3 } from "@dotmix/compiler-semantic";
import { extractAndTranspileScript, analyze, stripDirectiveImportsFromJs } from "@dotmix/compiler-semantic";
import type { CssCompileResult } from "@dotmix/compiler-css";
import type { SsrOptions, SsrCompilationResult } from "./types.js";
import { buildSsrImplicitPrimitives, escapeHtml, SSR_RUNTIME_PREAMBLE } from "./escape.js";
import { transformSsrExpression } from "./expression-rewriter.js";
import { createSsrEmitContext, emitSsrComponentSectionsAndChildren, emitSsrDirectiveAttributes, emitSsrDirectiveNode, unhandledSsrNodeError, renderUsedSsrHelpers, hasSsrDirectiveModifiers, rewriteBareGettersForSsr, type SsrHelperId } from "./directives/index.js";
import { analyzeSsrHydrationMeta } from "./directives/island-ssr.js";
import { MixDiagnosticError } from "@dotmix/diagnostics";
import { buildSsrSourceMap, SSR_MARK_END, SSR_MARK_MID, SSR_MARK_START, type SsrExprAnchor } from "./sourcemap-ssr.js";

export function compileToSsr(
  descriptor: ComponentDescriptor | ComponentNode,
  cssResult?: CssCompileResult,
  options: SsrOptions = {}
): SsrCompilationResult {
  const includeMarkers = options.includeHydrationMarkers ?? true;
  const scopeHash = options.scopeHash || cssResult?.scopeAttribute || cssResult?.scopeId;
  const css = cssResult?.code || cssResult?.css || "";

  const rootNode: ComponentNode = "ast" in descriptor ? descriptor.ast : descriptor;

  let desc: ComponentDescriptor | undefined = "signals" in descriptor ? descriptor : undefined;
  if (!desc) {
    // Always analyze, scriptless included, with filename/source for spans:
    // otherwise undefined components/expressions render as nothing.
    desc = analyze(rootNode, {
      filename: options.filename ?? rootNode.span.file ?? "Component.mix",
      throwOnError: false,
      ...(options.source !== undefined ? { source: options.source } : {})
    });
  }
  // A caller-supplied descriptor is not trusted blindly: throwOnError:false
  // descriptors still carry error diagnostics. (`props` is implicit in SSR.)
  const descErrors = (desc.diagnostics ?? []).filter(
    (d) => d.severity === "error" &&
      !(d.code === "MIX_ERR_UNRESOLVED_IDENTIFIER" && d.message.includes("'props'") &&
        !desc!.rootScope.bindings.has("props"))
  );
  if (descErrors.length > 0) {
    const first = descErrors[0]!;
    throw new MixDiagnosticError({
      ...first,
      message: descErrors.length > 1
        ? `${first.message} (and ${descErrors.length - 1} more error${descErrors.length > 2 ? "s" : ""})`
        : first.message
    });
  }

  const signals = new Set<string>();
  if (desc) {
    for (const s of desc.signals) signals.add(s);
    for (const c of desc.computeds) signals.add(c);
  }

  const wantsSsrMap = options.sourceMap !== false && Boolean(options.source);
  const anchors: SsrExprAnchor[] = [];
  function transformExpr(raw: string, ast: ESTreeNode | undefined, shadowed: ReadonlySet<string> = new Set()): string {
    const out = rewriteBareGettersForSsr(raw, ast, signals, shadowed, transformSsrExpression);
    const srcOff = ast?.loc?.start.offset ?? ast?.start ?? -1;
    if (!wantsSsrMap || srcOff < 0 || !out) return out;
    const id = anchors.length;
    anchors.push({ raw, emitted: out, srcOffset: srcOff });
    return `${SSR_MARK_START}${id}${SSR_MARK_MID}${out}${SSR_MARK_END}`;
  }

  let imports = "";
  let scriptBody = "";
  let bodyMaps: readonly (readonly ScriptLineMapping[])[] | undefined;
  if (rootNode.script) {
    const isTs = rootNode.script.lang === "ts";
    const transpiled = extractAndTranspileScript(rootNode.script.content, isTs);
    imports = stripDirectiveImportsFromJs(transpiled.importsCode, !desc?.hasPlainCanComponent, isTs ? '"use strict";' : "");
    scriptBody = transpiled.bodyCode;
    bodyMaps = transpiled.bodyMappings;
  }

  let markerId = 0;
  let hydrateOverride: { readonly when: HydrateWhen; readonly media: string | null } | null = null;
  const parts: string[] = [];
  const usedHelpers = new Set<SsrHelperId>();
  const ssrCtx = createSsrEmitContext({ mode: options.mode ?? "development", includeMarkers, signalNames: signals, nextMarkerId: () => markerId++, transformExpr, emitNode: (childNode, childShadowed) => generateNode(childNode, childShadowed), parts, usedHelpers });

  function generateNode(node: TemplateNode, shadowed: ReadonlySet<string> = new Set()): void {
    switch (node.type) {
      case "Text": {
        const textNode = node as TextNode;
        parts.push(`__html += ${JSON.stringify(escapeHtml(textNode.value))};\n`);
        break;
      }

      case "Interpolation": {
        const interp = node as InterpolationNode;
        const id = markerId++;
        const expr = transformExpr(interp.rawExpression, interp.expression, shadowed);
        if (includeMarkers) {
          parts.push(`__html += "<!--mix:t:${id}-->" + __escapeHtml(${expr}) + "<!--/mix:t:${id}-->";\n`);
        } else {
          parts.push(`__html += __escapeHtml(${expr});\n`);
        }
        break;
      }

      case "Element": {
        const el = node as ElementNode;
        generateElement(el.tag, el.attributes, el.children, el.selfClosing, shadowed);
        break;
      }

      case "DynamicElement": {
        const dyn = node as DynamicElementNode;
        const tagExpr = transformExpr(dyn.rawTagExpression, dyn.tagExpression, shadowed);
        parts.push(`{\n`);
        // Same resolution and tag-name check as the client createDynamicElement (getter read once, MIX_ERR_PARSE_SYNTAX).
        parts.push(`  const __tagValue = (${tagExpr});\n  const __tag = typeof __tagValue === "function" && __tagValue.length === 0 ? __tagValue() : __tagValue;\n  if (typeof __tag !== "string" || !/^[a-zA-Z][a-zA-Z0-9-]*$/.test(__tag)) throw Object.assign(new Error("[MIX_ERR_PARSE_SYNTAX] Invalid dynamic element tag name: \\"" + String(__tag) + "\\"."), { name: "MixError", code: "MIX_ERR_PARSE_SYNTAX" });\n`);
        // Same blocked-tag policy as the client (@dotmix/runtime security/dynamic-tag-policy).
        parts.push(`  if (__SSR_BLOCKED_DYNAMIC_TAGS.has(__tag.toLowerCase())) throw Object.assign(new Error("[MIX_ERR_PARSE_SYNTAX] Dynamic element tag \\"" + __tag + "\\" is not allowed: elements that run code, load documents or change parsing (script, style, frames, object, embed, base, meta, link, noscript and similar) cannot be created from a dynamic tag."), { name: "MixError", code: "MIX_ERR_PARSE_SYNTAX" });\n`);
        parts.push(`  __html += "<" + __tag;\n`);
        if (scopeHash) {
          parts.push(`  __html += " ${scopeHash}";\n`);
        }
        generateAttributes(dyn.attributes, shadowed);
        parts.push(`  __html += ">";\n`);
        for (const child of dyn.children) {
          generateNode(child, shadowed);
        }
        parts.push(`  __html += "</" + __tag + ">";\n`);
        parts.push(`}\n`);
        break;
      }

      case "IfBlock": {
        const ifBlock = node as IfBlockNode;
        generateIfBlock(ifBlock, shadowed);
        break;
      }

      case "EachBlock": {
        const each = node as EachBlockNode;
        const id = markerId++;
        if (includeMarkers) parts.push(`__html += "<!--mix:each:${id}-->";\n`);
        const collExpr = transformExpr(each.rawCollection, each.collection, shadowed);
        const indexVar = each.indexIdentifier || `__idx_${id}`;
        const nextShadowed = new Set(shadowed);
        nextShadowed.add(each.itemIdentifier);
        if (each.indexIdentifier) nextShadowed.add(each.indexIdentifier);

        parts.push(`{\n`);
        parts.push(`  const __list = (${collExpr}) || [];\n`);
        parts.push(`  let ${indexVar} = 0;\n`);
        parts.push(`  for (const ${each.itemIdentifier} of __list) {\n`);
        if (includeMarkers) {
          parts.push(`    __html += "<!--mix:item:" + ${indexVar} + "-->";\n`);
        }
        for (const child of each.children) {
          generateNode(child, nextShadowed);
        }
        if (includeMarkers) {
          parts.push(`    __html += "<!--/mix:item:" + ${indexVar} + "-->";\n`);
        }
        parts.push(`    ${indexVar}++;\n`);
        parts.push(`  }\n`);
        parts.push(`}\n`);
        if (includeMarkers) {
          parts.push(`__html += "<!--/mix:each:${id}-->";\n`);
        }
        break;
      }

      case "SlotOutlet": {
        const slot = node as SlotOutletNode;
        const slotName = slot.name ? JSON.stringify(slot.name) : '"default"';
        parts.push(`if (__props.slots && __props.slots[${slotName}]) {\n`);
        parts.push(`  __html += __ssrHtmlString(__props.slots[${slotName}](__props), "Slot " + ${slotName});\n`);
        parts.push(`} else if (${slotName} === "default" && __props.children) {\n`);
        parts.push(`  __html += typeof __props.children === "function" ? __ssrHtmlString(__props.children(__props), "Children") : __escapeHtml(__props.children);\n`);
        parts.push(`} else {\n`);
        for (const child of slot.fallback) {
          generateNode(child, shadowed);
        }
        parts.push(`}\n`);
        break;
      }

      case "ComponentCall": {
        const call = node as ComponentCallNode;
        const id = markerId++;
        const spec = desc?.imports.get(call.name) ?? "";
        const propEntries: string[] = [];
        for (const attr of call.attributes) {
          if (attr.type === "StaticAttribute") {
            const isBooleanShorthand =
              attr.value === "" && attr.span.end.offset - attr.span.start.offset === attr.name.length;
            const val = isBooleanShorthand ? "true" : JSON.stringify(attr.value);
            propEntries.push(`${JSON.stringify(attr.name)}: ${val}`);
          } else if (attr.type === "DynamicAttribute") {
            if (attr.templateValue) {
              const savedLength = parts.length;
              for (const tmplChild of attr.templateValue) {
                generateNode(tmplChild, shadowed);
              }
              const subBody = parts.splice(savedLength).join("");
              propEntries.push(
                `${JSON.stringify(attr.name)}: () => {\n  let __html = "";\n${subBody}  return __html;\n}`
              );
            } else {
              const expr = transformExpr(attr.rawExpression, attr.expression, shadowed);
              propEntries.push(`get ${JSON.stringify(attr.name)}() { return (${expr}); }`);
            }
          }
        }

        if (call.children.some((child) => child.type === "Section")) {
          emitSsrComponentSectionsAndChildren(ssrCtx, call, shadowed, propEntries);
        } else if (call.children.length > 0) {
          const savedLength = parts.length;
          for (const child of call.children) {
            generateNode(child, shadowed);
          }
          const childBody = parts.splice(savedLength).join("");
          const childFn = `() => {\n  let __html = "";\n${childBody}  return __html;\n}`;
          propEntries.push(`children: ${childFn}`);
          propEntries.push(`slots: { default: ${childFn} }`);
        }

        // A child receives only the props written on its own call, as on the
        // client. Spreading the parent's props leaked them into the child's
        // markup and data-props, and made the child's slot render the
        // parent's children.
        const propsLit = `{ ${propEntries.join(", ")} }`;
        const overrideWhen = hydrateOverride?.when ?? null;
        const overrideMedia = hydrateOverride?.media ?? null;
        const mediaAttr = overrideMedia
          ? ` data-media="${escapeHtml(overrideMedia).replace(/"/g, "&quot;")}"`
          : "";
        const trigger = overrideWhen && overrideWhen !== "never" ? overrideWhen : "idle";
        const force = overrideWhen !== null && overrideWhen !== "never";
        const block = overrideWhen === "never";

        // An undefined component or a non-string result is a coded runtime
        // diagnostic, never a silently dropped subtree.
        parts.push(`{\n`);
        parts.push(`  const __comp = ${call.name};\n`);
        parts.push(`  if (typeof __comp !== "function" && !(__comp && typeof __comp.renderToString === "function")) throw Object.assign(new Error("[MIX_ERR_UNRESOLVED_IDENTIFIER] Component '${call.name}' is not defined in SSR render."), { name: "MixError", code: "MIX_ERR_UNRESOLVED_IDENTIFIER" });\n`);
        parts.push(`  const __compProps = ${propsLit};\n`);
        parts.push(`  const __renderComp = () => __ssrHtmlString(typeof __comp.renderToString === "function" ? __comp.renderToString(__compProps, __ctx) : __comp(__compProps), "Component '${call.name}'");\n`);
        parts.push(`  const __spec = ${JSON.stringify(spec)};\n`);
        parts.push(`  const __isExplicitNever = ${String(block)} || Boolean(__ctx.__suppressIslands);\n`);
        parts.push(`  if (__isExplicitNever && __spec && Array.isArray(__ctx.__suppressedSpecifiers)) {\n`);
        parts.push(`    __ctx.__suppressedSpecifiers.push([__ctx.__moduleKey ?? "", __spec]);\n`);
        parts.push(`  }\n`);
        parts.push(
          `  const __autoIsland = ${force ? "true" : "Boolean(__comp.__mixHydrationMeta?.isInteractive)"};\n`
        );
        parts.push(`  const __emitIsland = !__isExplicitNever && !__ctx.__insideIsland && __spec.length > 0 && __autoIsland;\n`);
        parts.push(`  if (__emitIsland) {\n    const __serializableProps = {};\n    for (const [__k, __v] of Object.entries(__compProps)) {\n      if (__k !== "children" && __k !== "slots" && typeof __v !== "function") __serializableProps[__k] = __v;\n    }\n`);
        parts.push(`    const __ownerAttr = __ctx.__moduleKey ? __escapeAttr("data-island-owner", __ctx.__moduleKey) : "";\n`);
        parts.push(
          `    __html += '<mix-island data-island-id="isl_${id}" data-component=${JSON.stringify(call.name)} data-hydrate=${JSON.stringify(trigger)}${mediaAttr}' + __ownerAttr + __escapeAttr("data-island-specifier", __spec) + __escapeAttr("data-props", JSON.stringify(__serializableProps)) + '>';\n`
        );
        parts.push(`    const __prevInsideIsland = __ctx.__insideIsland;\n    __ctx.__insideIsland = true;\n    try { __html += __renderComp(); } finally { __ctx.__insideIsland = __prevInsideIsland; }\n    __html += "</mix-island>";\n`);
        parts.push(`  } else {\n`);
        if (includeMarkers) {
          parts.push(`    __html += "<!--mix:c:${id}-->";\n`);
        }
        parts.push(`    __html += __renderComp();\n`);
        if (includeMarkers) {
          parts.push(`    __html += "<!--/mix:c:${id}-->";\n`);
        }
        parts.push(`  }\n`);
        parts.push(`}\n`);
        break;
      }

      case "Hydrate": {
        const hyd = node as HydrateNode;
        const prevOverride = hydrateOverride;
        hydrateOverride = { when: hyd.when, media: hyd.media };
        if (hyd.when === "never") {
          parts.push(`{\n  const __prevSuppress = __ctx.__suppressIslands;\n  __ctx.__suppressIslands = true;\n  try {\n`);
          for (const child of hyd.children) {
            generateNode(child, shadowed);
          }
          parts.push(`  } finally {\n    __ctx.__suppressIslands = __prevSuppress;\n  }\n}\n`);
        } else {
          for (const child of hyd.children) {
            generateNode(child, shadowed);
          }
        }
        hydrateOverride = prevOverride;
        break;
      }

      case "AwaitBlock": {
        const awaitBlock = node as AwaitBlockNode;
        const id = markerId++;
        if (includeMarkers) {
          parts.push(`__html += "<!--mix:await:${id}-->";\n`);
        }
        const awaitExpr = transformExpr(awaitBlock.rawExpression, awaitBlock.expression, shadowed);
        parts.push(`{\n`);
        parts.push(`  const __awaitTarget = (${awaitExpr});\n`);
        parts.push(`  const __isPromise = __awaitTarget !== null && typeof __awaitTarget === "object" && typeof __awaitTarget.then === "function";\n`);
        parts.push(`  const __isPendingResource = __awaitTarget !== null && typeof __awaitTarget === "object" && "loading" in __awaitTarget && typeof __awaitTarget.loading === "function" && __awaitTarget.loading();\n`);
        parts.push(`  if (__isPromise || __isPendingResource) {\n`);
        for (const child of awaitBlock.pending) {
          generateNode(child, shadowed);
        }
        parts.push(`  } else {\n`);
        const thenVar = awaitBlock.thenIdentifier || `__resolved_${id}`;
        const nextShadowed = new Set(shadowed);
        if (awaitBlock.thenIdentifier) nextShadowed.add(awaitBlock.thenIdentifier);
        parts.push(`    const ${thenVar} = (__awaitTarget !== null && typeof __awaitTarget === "object" && "data" in __awaitTarget && typeof __awaitTarget.data === "function") ? __awaitTarget.data() : __awaitTarget;\n`);
        for (const child of awaitBlock.thenBranch) {
          generateNode(child, nextShadowed);
        }
        parts.push(`  }\n`);
        parts.push(`}\n`);
        if (includeMarkers) {
          parts.push(`__html += "<!--/mix:await:${id}-->";\n`);
        }
        break;
      }

      case "Comment":
        // Template comments are not written to server HTML (unchanged behaviour, now explicit).
        break;

      default:
        if (!emitSsrDirectiveNode(ssrCtx, node, shadowed)) throw unhandledSsrNodeError(node);
        break;
    }
  }

  function generateIfBlock(ifBlock: IfBlockNode, shadowed: ReadonlySet<string>): void {
    const id = markerId++;
    if (includeMarkers) {
      parts.push(`__html += "<!--mix:if:${id}-->";\n`);
    }
    const cond = transformExpr(ifBlock.rawCondition, ifBlock.condition, shadowed);
    parts.push(`if (${cond}) {\n`);
    for (const child of ifBlock.consequent) {
      generateNode(child, shadowed);
    }
    let alt = ifBlock.alternate;
    while (alt) {
      if (Array.isArray(alt)) {
        parts.push(`} else {\n`);
        for (const child of alt) {
          generateNode(child, shadowed);
        }
        break;
      } else if ("type" in alt && alt.type === "IfBlock") {
        const altIf = alt as IfBlockNode;
        const altCond = transformExpr(altIf.rawCondition, altIf.condition, shadowed);
        parts.push(`} else if (${altCond}) {\n`);
        for (const child of altIf.consequent) {
          generateNode(child, shadowed);
        }
        alt = altIf.alternate;
      } else {
        break;
      }
    }
    parts.push(`}\n`);
    if (includeMarkers) {
      parts.push(`__html += "<!--/mix:if:${id}-->";\n`);
    }
  }

  function generateElement(
    tagName: string,
    attributes: readonly AttributeNode[],
    children: readonly TemplateNode[],
    selfClosing: boolean,
    shadowed: ReadonlySet<string>
  ): void {
    parts.push(`__html += "<${tagName}";\n`);
    if (scopeHash) {
      parts.push(`__html += " ${scopeHash}";\n`);
    }
    generateAttributes(attributes, shadowed);
    const lowerTag = tagName.toLowerCase();
    if (
      selfClosing &&
      children.length === 0 &&
      (HTML_VOID_ELEMENTS.has(lowerTag) || SVG_ELEMENTS.has(tagName))
    ) {
      parts.push(`__html += " />";\n`);
      return;
    }
    parts.push(`__html += ">";\n`);
    for (const child of children) {
      generateNode(child, shadowed);
    }
    parts.push(`__html += "</${tagName}>";\n`);
  }

  function generateAttributes(
    attributes: readonly AttributeNode[],
    shadowed: ReadonlySet<string>
  ): void {
    if (hasSsrDirectiveModifiers(attributes)) {
      emitSsrDirectiveAttributes(ssrCtx, attributes, shadowed);
      return;
    }
    for (const attr of attributes) {
      if (attr.type === "StaticAttribute") {
        if (attr.name.startsWith("on:")) {
          // Event handlers omitted in SSR
          continue;
        }
        if (attr.value === null) {
          parts.push(`__html += " " + ${JSON.stringify(attr.name)};\n`);
        } else {
          parts.push(
            `__html += __escapeAttr(${JSON.stringify(attr.name)}, ${JSON.stringify(attr.value)});\n`
          );
        }
      } else if (attr.type === "DynamicAttribute") {
        const dynAttr = attr as DynamicAttributeNode;
        const expr = transformExpr(dynAttr.rawExpression, dynAttr.expression, shadowed);
        parts.push(
          `__html += __escapeAttr(${JSON.stringify(dynAttr.name)}, ${expr});\n`
        );
      } else if (attr.type === "BindBinding") {
        const bind = attr as BindBindingNode;
        const propName = bind.name === "checked" ? "checked" : "value";
        const expr = transformExpr(bind.rawTarget, bind.target, shadowed);
        parts.push(
          `__html += __escapeAttr(${JSON.stringify(propName)}, ${expr});\n`
        );
      }
    }
  }

  // Generate body from root component template
  for (const templateItem of rootNode.template) {
    generateNode(templateItem);
  }

  const hasPropsDeclaration = desc
    ? desc.rootScope.bindings.has("props")
    : false;
  const hasImportedOnMount = desc ? desc.imports.has("onMount") : false;
  const hasLocalOnMountDeclaration =
    !hasImportedOnMount && desc ? desc.rootScope.bindings.has("onMount") : false;

  const hydrationMeta = analyzeSsrHydrationMeta(rootNode, desc);
  const helperCode = renderUsedSsrHelpers(usedHelpers);
  const ssrOnMountPreamble = !hasImportedOnMount && !hasLocalOnMountDeclaration ? "\nfunction onMount() {}\n" : "";
  const ssrImplicitPrimitives = buildSsrImplicitPrimitives(
    desc?.imports,
    desc?.rootScope.bindings
  );
  const preBody = `\n${imports}\n\n${SSR_RUNTIME_PREAMBLE}${ssrOnMountPreamble}${helperCode ? "\n\n" + helperCode : ""}\n\nexport function renderToString(__props = {}, __ctx = {}) {\n  const __prevModuleKey = __ctx.__moduleKey;\n  if (renderToString.__mixModuleKey) __ctx.__moduleKey = renderToString.__mixModuleKey;\n  const __compLabel = renderToString.__mixModuleKey || ${JSON.stringify(rootNode.span.file ?? "Component")};\n  if (Array.isArray(__ctx.__componentStack)) __ctx.__componentStack.push(__compLabel);\n  try {\n    const defineProps = (defaults) => Object.assign({}, defaults, __props);\n${ssrImplicitPrimitives}${!hasPropsDeclaration ? "    const props = __props;\n" : ""}`;
  const bodyStartLine = preBody.split("\n").length - 1;
  const markedCode = `${preBody}${scriptBody}\n    let __html = "";\n${parts.join("")}    return __html;\n  } catch (__ssrErr) {\n    if (__ssrErr && typeof __ssrErr === "object" && Array.isArray(__ctx.__componentStack) && !("__mixComponentStack" in __ssrErr)) {\n      try { __ssrErr.__mixComponentStack = [...__ctx.__componentStack]; } catch {}\n    }\n    throw __ssrErr;\n  } finally {\n    if (Array.isArray(__ctx.__componentStack)) __ctx.__componentStack.pop();\n    __ctx.__moduleKey = __prevModuleKey;\n  }\n}\n\nexport function renderToStream(__props = {}, onChunk, __ctx = {}) {\n  const html = renderToString(__props, __ctx);\n  if (typeof onChunk === "function") onChunk(html);\n  return (async function* () { yield html; })();\n}\n\nexport const css = ${JSON.stringify(css)};\n`;
  let finalCode = markedCode;
  let map: SourceMapV3 | undefined;
  if (wantsSsrMap && options.source) {
    const built = buildSsrSourceMap({ filename: options.filename ?? rootNode.span.file ?? "Component.tix", originalSource: options.source, markedCode, script: rootNode.script, ...(bodyMaps ? { bodyMappings: bodyMaps } : {}), bodyStartLine, exprAnchors: anchors });
    finalCode = built.code;
    map = built.map;
  }
  return { code: finalCode, css, ...(map ? { map } : {}), hydrationMeta };
}
