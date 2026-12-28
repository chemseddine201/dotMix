/**
 * @dotmix/compiler-codegen/generator — Main `generate()` pipeline combining CSS compilation, script transpilation, and DOM codegen.
 */

import {
  extractAndTranspileScript,
  stripDirectiveImportsFromJs,
  type ComponentDescriptor,
  type ScriptLineMapping,
  type SourceMapV3
} from "@dotmix/compiler-semantic";
import { compileCss, preprocessCss, computeScopeHash } from "@dotmix/compiler-css";
import {
  AUTO_IMPORTABLE_RUNTIME_PRIMITIVES,
  sanitizeComponentIdentifier,
  indentLines,
  type CodegenOptions,
  type CodegenResult
} from "./types.js";
import { CodegenContext } from "./context.js";
import { buildComponentSourceMap } from "./source-map-builder.js";

/**
 * True when `specifier` is one of the component's own stylesheets: a file in the component's folder
 * (`./Card.scss`, `./Card.header.less`). Those are scoped to the component. A stylesheet from another
 * folder (`./styles/global.scss`, `../shared/reset.css`) is global and compiled without scoping.
 */
export function isComponentStylesheet(specifier: string): boolean {
  const withoutQuery = specifier.split("?")[0] ?? specifier;
  return withoutQuery.startsWith("./") && !withoutQuery.slice(2).includes("/");
}

export function generate(
  descriptor: ComponentDescriptor,
  options?: CodegenOptions
): CodegenResult {
  const filename = options?.filename ?? descriptor.filename ?? "Component.mix";
  const componentName = sanitizeComponentIdentifier(
    options?.componentName ?? filename
  );
  // Emitted verbatim: the specifier is the runtime module's identity (see CodegenOptions.runtimeImportPath).
  const runtimeImportPath = options?.runtimeImportPath ?? "@dotmix/runtime";
  const hmrEnabled = options?.hmr ?? false;

  // 1. Compile component <style> or external CSS imports if present
  let compiledCss: string | undefined;
  let scopeId: string | undefined;
  let scopeAttribute: string | undefined;

  let rawCssToCompile = "";
  let isScoped = true;
  const styleDependencies: string[] = [];

  // `resolveStyle` contract: it must throw for a stylesheet it cannot find.
  // Returning "" means the file exists and is empty; a missing file that
  // silently became "" shipped unstyled components with a green build.
  const readStyle = (specifier: string, from = filename): string => {
    if (!options?.resolveStyle) {
      throw new Error(`Cannot compile stylesheet "${specifier}" imported by '${from}': no resolveStyle resolver was provided.`);
    }
    return options.resolveStyle(specifier, from);
  };
  const preStyle = (content: string, styleFilename: string, lang?: string): string => {
    const pre = preprocessCss(content, {
      filename: styleFilename,
      ...(lang ? { lang } : {}),
      readFile: (rel, from) => readStyle(rel, from)
    });
    styleDependencies.push(...pre.dependencies);
    return pre.code;
  };

  if (descriptor.ast.style) {
    const style = descriptor.ast.style;
    isScoped = style.scoped;
    const lang = (style as { lang?: string }).lang;
    if (style.src) {
      // Content may be pre-filled by the frontend extractor; either way the
      // external file's language (src extension or explicit lang) decides
      // preprocessing, and partials resolve relative to the src file.
      const content = style.content && style.content.trim().length > 0
        ? style.content
        : readStyle(style.src);
      rawCssToCompile = preStyle(content, style.src, lang);
    } else if (style.content && style.content.trim().length > 0) {
      rawCssToCompile = lang && lang !== "css"
        ? preStyle(style.content, filename, lang)
        : style.content;
    }
  }

  let rawGlobalCss = "";
  if (descriptor.cssImports && descriptor.cssImports.length > 0) {
    const hasStyleBlock = rawCssToCompile.length > 0;
    const componentPieces: string[] = [];
    const globalPieces: string[] = [];
    for (const cssFile of descriptor.cssImports) {
      const isOwnStylesheet = isComponentStylesheet(cssFile);
      // Resolve even when a <style> block replaces the component's own
      // stylesheet: importing a missing file is an error either way.
      const content = readStyle(cssFile);
      if (isOwnStylesheet && hasStyleBlock) continue;
      const code = preStyle(content, cssFile);
      (isOwnStylesheet ? componentPieces : globalPieces).push(code);
    }
    if (componentPieces.length > 0) {
      rawCssToCompile = componentPieces.join("\n");
    }
    if (globalPieces.length > 0) {
      rawGlobalCss = globalPieces.join("\n");
    }
  }

  if (rawCssToCompile.trim().length > 0) {
    const normFile = filename.replace(/\\/g, "/");
    const cssResult = compileCss(rawCssToCompile, {
      filename,
      scoped: isScoped,
      ...(options?.scopeId !== undefined
        ? { scopeId: options.scopeId }
        : hmrEnabled
          ? { scopeHash: computeScopeHash(normFile) }
          : {}),
      baseOffset: descriptor.ast.style?.span.start.offset ?? 0,
      baseLine: descriptor.ast.style?.span.start.line ?? 1
    });
    compiledCss = cssResult.code;
    scopeId = cssResult.scopeId;
    if (isScoped) {
      scopeAttribute = cssResult.scopeAttribute;
    }
  }

  let globalCss: string | undefined;
  if (rawGlobalCss.trim().length > 0) {
    globalCss = compileCss(rawGlobalCss, { filename, scoped: false }).code;
    compiledCss = compiledCss === undefined ? globalCss : `${globalCss}\n${compiledCss}`;
  }

  // 2. Separate and transpile <script> imports and body statements
  let userImportsCode = "";
  let userBodyCode = "";
  let userBodyMappings: readonly (readonly ScriptLineMapping[])[] | undefined;
  let userPostambleCode = "";
  let userPostambleMappings: readonly (readonly ScriptLineMapping[])[] | undefined;

  if (descriptor.ast.script) {
    const isTs =
      descriptor.ast.script.lang === "ts" || filename.endsWith(".tix");
    const separated = extractAndTranspileScript(
      descriptor.ast.script.content,
      isTs
    );
    userImportsCode = stripDirectiveImportsFromJs(
      separated.importsCode,
      !descriptor.hasPlainCanComponent,
      isTs ? '"use strict";' : ""
    );
    if (runtimeImportPath !== "@dotmix/runtime" && userImportsCode.length > 0) {
      if (runtimeImportPath.endsWith("/index.js")) {
        const runtimeDistRoot = runtimeImportPath.slice(0, -"/index.js".length);
        for (const subpath of ["directives", "forms", "permissions", "core", "dom", "platform", "security", "typecheck"]) {
          const packageSpecifier = `@dotmix/runtime/${subpath}`;
          const targetSpecifier = JSON.stringify(`${runtimeDistRoot}/${subpath}/index.js`);
          userImportsCode = userImportsCode
            .replaceAll(`"${packageSpecifier}"`, targetSpecifier)
            .replaceAll(`'${packageSpecifier}'`, targetSpecifier);
        }
      }
      userImportsCode = userImportsCode
        .replaceAll('"@dotmix/runtime"', JSON.stringify(runtimeImportPath))
        .replaceAll("'@dotmix/runtime'", JSON.stringify(runtimeImportPath));
    }
    userBodyCode = separated.bodyCode;
    userBodyMappings = separated.bodyMappings;
    if (descriptor.ast.script.postamble) {
      const postSep = extractAndTranspileScript(
        descriptor.ast.script.postamble,
        isTs
      );
      userPostambleCode = postSep.bodyCode;
      userPostambleMappings = postSep.bodyMappings;
    }
  }

  // 3. Build runtime import header (avoiding duplicate bindings already imported by user)
  const runtimeImports: string[] = [];
  for (const prim of AUTO_IMPORTABLE_RUNTIME_PRIMITIVES) {
    if (!descriptor.imports.has(prim)) {
      runtimeImports.push(prim);
    }
  }
  for (const name of [
    "withComponentProps", "createElement", "createSvgElement", "createTextNode",
    "createComment", "setText", "setAttribute", "addEventListener", "bindRef",
    "insertNode", "injectStylesheet", "createConditional", "createDynamicElement",
    "createKeyedEach", "mountComponent", "renderSlot", "bindValue", "bindChecked",
    "createAwaitBlock"
  ]) {
    runtimeImports.push(`${name} as __${name}`);
  }
  if (hmrEnabled) {
    for (const name of ["hmrSeedSignal", "hmrTrackSignal", "hmrSwapComponent", "getActiveInstanceKey"]) {
      runtimeImports.push(`${name} as __${name}`);
    }
  }

  // 4. Emit template DOM construction instructions
  const hmrFunctionSet = new Set(descriptor.functions);
  const resolvedMode = options?.mode ?? "development";
  const wantsSourceMap = options?.sourceMap !== false;
  const originalSource = options?.source ?? "";
  const ctx = new CodegenContext(
    scopeAttribute,
    hmrEnabled,
    hmrFunctionSet,
    resolvedMode,
    filename,
    wantsSourceMap && originalSource.length > 0
  );
  const rootFragVar = "__root";
  const templateLines = ctx.emitTemplateNodes(
    descriptor.ast.template,
    rootFragVar,
    new Map(),
    false
  );
  for (const helperSpec of ctx.usedDirectiveHelpers) {
    runtimeImports.push(helperSpec);
  }

  const functionBodyLines: string[] = [];
  if (hmrEnabled) {
    functionBodyLines.push(`const __hmrInstanceKey = __getActiveInstanceKey();`);
  }
  if (!hmrEnabled && compiledCss !== undefined && scopeId !== undefined) {
    functionBodyLines.push(
      `__injectStylesheet(${JSON.stringify(scopeId)}, ${JSON.stringify(compiledCss)});`
    );
  }
  const bodyOffsetInFn = userBodyCode.length > 0 ? functionBodyLines.join("\n").split("\n").length - (functionBodyLines.length === 0 ? 1 : 0) : -1;
  if (userBodyCode.length > 0) {
    functionBodyLines.push(userBodyCode);
  }
  if (hmrEnabled && descriptor.signals.length > 0) {
    for (const sig of descriptor.signals) {
      functionBodyLines.push(
        `if (typeof ${sig} === "function") {`,
        `  const __savedVal = __hmrSeedSignal(__hmrInstanceKey, ${JSON.stringify(sig)}, undefined);`,
        `  if (__savedVal !== undefined) {`,
        `    if (typeof ${sig}.set === "function") {`,
        `      ${sig}.set(__savedVal);`,
        `    } else if (typeof set${sig.charAt(0).toUpperCase() + sig.slice(1)} === "function") {`,
        `      set${sig.charAt(0).toUpperCase() + sig.slice(1)}(__savedVal);`,
        `    }`,
        `  }`,
        `  __hmrTrackSignal(__hmrInstanceKey, ${JSON.stringify(sig)}, () => ${sig}());`,
        `}`
      );
    }
  }

  functionBodyLines.push(
    `const ${rootFragVar} = document.createDocumentFragment();`,
    ...templateLines,
    `return [...${rootFragVar}.childNodes];`
  );

  const moduleLines: string[] = [
    `import { ${runtimeImports.join(", ")} } from ${JSON.stringify(runtimeImportPath)};`
  ];
  if (userImportsCode.length > 0) {
    moduleLines.push(userImportsCode);
  }
  moduleLines.push(
    "",
    `export function ${componentName}(__props = {}) {`,
    `  return __withComponentProps(__props, () => {`
  );
  const fnBodyStartLine = moduleLines.join("\n").split("\n").length;
  moduleLines.push(
    indentLines(functionBodyLines.join("\n"), 4),
    `  });`,
    `}`,
    `export default ${componentName};`
  );
  if (resolvedMode === "development") {
    moduleLines.push(
      `${componentName}.__mix_dev = { name: ${JSON.stringify(componentName)}, file: ${JSON.stringify(ctx.formatDevFile())} };`
    );
  }
  if (hmrEnabled) {
    const normFile = filename.replace(/\\/g, "/");
    const modId = normFile.includes("/src/")
      ? "/src/" + normFile.split("/src/")[1]
      : "/" + (normFile.split("/").pop() ?? "Component.mix");
    moduleLines.push(
      `${componentName}.__mix_hmr_id = ${JSON.stringify(modId)};`,
      `if (typeof import.meta !== "undefined" && import.meta.hot) {`,
      `  /* import.meta.hot.accept() */`,
      `  import.meta.hot.accept((__newMod) => {`,
      `    if (__newMod && __newMod.${componentName}) {`,
      `      __hmrSwapComponent(${JSON.stringify(modId)}, __newMod.${componentName});`,
      `    }`,
      `  });`,
      `}`
    );
  }
  let postambleStartLine = -1;
  if (userPostambleCode.length > 0) {
    postambleStartLine = moduleLines.join("\n").split("\n").length;
    moduleLines.push(userPostambleCode);
  }
  moduleLines.push("");

  const jsCode = moduleLines.join("\n");

  let finalJsCode = jsCode;
  // 5. Generate exact script + template SourceMapV3 if requested (default: true)
  let map: SourceMapV3 | undefined;
  if (wantsSourceMap) {
    const builtMap = buildComponentSourceMap({
      filename,
      originalSource,
      jsCode,
      script: descriptor.ast.script,
      ...(userBodyMappings ? { bodyMappings: userBodyMappings } : {}),
      bodyStartLine: bodyOffsetInFn >= 0 ? fnBodyStartLine + bodyOffsetInFn : -1,
      bodyIndent: 4,
      ...(userPostambleMappings ? { postambleMappings: userPostambleMappings } : {}),
      postambleStartLine,
      exprAnchors: ctx.exprAnchors
    });
    finalJsCode = builtMap.code;
    map = builtMap.map;
  }

  return Object.freeze({
    js: finalJsCode,
    code: finalJsCode,
    ...(compiledCss !== undefined ? { css: compiledCss } : {}),
    ...(globalCss !== undefined ? { globalCss } : {}),
    ...(scopeId !== undefined ? { scopeId } : {}),
    ...(scopeAttribute !== undefined ? { scopeAttribute } : {}),
    ...(map !== undefined ? { map } : {}),
    ...(styleDependencies.length > 0 ? { styleDependencies: Object.freeze(styleDependencies) } : {})
  });
}
