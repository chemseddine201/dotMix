/**
 * Narrow runtime import planning for generated components.
 *
 * The 1.0 identity boundary is explicit: core/dom/security/platform are the
 * runtime, while permissions and forms are optional packages. Generated code
 * therefore imports each known symbol from its owning entry point instead of
 * pulling the runtime root (and, historically, optional code) into every app.
 */

export type RuntimeEntry = string & {} | "core"
  | "dom"
  | "security"
  | "platform"
  | "directives"
  | "typecheck"
  | "permissions"
  | "forms";

const CORE = [
  "ComputationState", "OwnerState", "ReactiveCycleError", "SIGNAL_BRAND", "batch",
  "collectComponentStack", "computed", "configureScheduler", "createCancellationSource",
  "createCancellationToken", "createContext", "createEffect", "createMemo",
  "createOwnerInstance", "createRef", "createResource", "createRoot", "createSignal",
  "defineProps", "disposeOwner", "endSourceTracking", "enqueueEffect",
  "extractErrorLocation", "findErrorHandler", "flushSync", "getActiveComponentProps",
  "getContext", "getCurrentOwner", "getErrorReporter", "isOwnerSuspended", "isSignal",
  "mark", "onCleanup", "onMount", "provideContext", "reportError", "reportWarning",
  "runEffect", "runWithOwner", "setContext", "setErrorReporter", "setOwnerSuspended",
  "signal", "trackSourceRead", "unlinkComputation", "untrack", "updateComputedIfNecessary",
  "useContext", "validateSources", "withComponentProps",
  // Type-only names commonly imported by components.
  "Signal", "Computed", "CancellationToken", "Context", "Owner", "Resource", "RefObject"
] as const;

const DOM = [
  "BOOLEAN_ATTRIBUTES", "DomStackRegistryContext", "ErrorBoundary", "HydrationWalker",
  "KeepAlive", "MIX_FOR_MAX_RANGE", "RequestContextKey", "SVG_NS", "Teleport", "Transition",
  "URL_ATTRIBUTES", "__mixAwaitWithTimeout", "__mixBindBooleanAttr", "__mixBindClassMap",
  "__mixBindConditionalAttr", "__mixBindDynamicAttr", "__mixBindFieldError",
  "__mixBindFieldValid", "__mixBindFormErrors", "__mixBindMatchAttr", "__mixBindStyleMap",
  "__mixCreateHeadCollector", "__mixCreateStackCollector", "__mixCsrfHeader", "__mixCsrfInput",
  "__mixCsrfToken", "__mixEachPipeline", "__mixEachWithEmpty", "__mixEmpty", "__mixEscapeJson",
  "__mixFieldError", "__mixFieldValid", "__mixFilterItems", "__mixFor", "__mixForRange",
  "__mixForTimes", "__mixFormErrors", "__mixHead", "__mixInclude", "__mixIncludeFirst",
  "__mixIsEmpty", "__mixIsSet", "__mixJson", "__mixJsonScript", "__mixLazy", "__mixLimitItems",
  "__mixMemo", "__mixMethodInput", "__mixOnConditionalEvent", "__mixOnEvent", "__mixOnce",
  "__mixPaginateItems", "__mixPrependStack", "__mixProvideRequestContext", "__mixPushStack",
  "__mixRenderStack", "__mixSession", "__mixSessionBlock", "__mixSetStyleProp", "__mixShow",
  "__mixSortItems", "__mixSpreadAttrs", "__mixSwitch", "__mixToggleClass", "addEventListener",
  "applyHmrUpdate", "bindChecked", "bindRef", "bindShow", "bindValue", "computeLinkKey",
  "computeLisIndices", "computeMetaKey", "createAwaitBlock", "createComment",
  "createConditional", "createDynamicElement", "createElement", "createErrorBoundary",
  "createHmrScope", "createKeepAlive", "createKeyedEach", "createPortal", "createSvgElement",
  "createTextNode", "createTransition", "createUniversalHeadCollector", "escapeHeadHtmlAttr",
  "escapeHeadHtmlText", "generateInstanceKey", "getActiveHeadCollector",
  "getActiveInstanceKey", "getActiveRequestContext", "getCspNonce", "getHydrationContext",
  "handleRootFailure", "hmrSeedSignal", "hmrSwapComponent", "hmrTrackSignal", "hydrate",
  "hydrateIslands", "hydrateRoot", "injectStylesheet", "insertNode", "isDomNode",
  "isForbiddenAttribute", "longestIncreasingSubsequence", "mount", "mountComponent",
  "normalizeSameValueZeroKey", "normalizeToNodeArray", "registerHmrInstance", "removeNode",
  "renderKeyedList", "renderSlot", "renderSwitch", "resolveImplicitKey",
  "resolveIncomingKeys", "resolveIslandModuleUrl", "runWithHeadCollector",
  "runWithHydrationSubtree", "runWithoutHydration", "serializeSafeJsonLd",
  "setActiveInstanceKey", "setAttribute", "setClassName", "setCspNonce",
  "setHydrationContext", "setRootErrorConfig", "setText", "toggleClass",
  "unregisterHmrInstance", "useHead", "AuthContext", "AuthProvider", "createAuth", "useAuth", "__mixAuth", "__mixGuest", "__mixProvideContext", "__mixUseContext", "__mixReadContext",
  "HeadCollector", "HeadLinkEntry", "HeadTagRecord", "StackCollector", "RequestContext",
  "UniversalHeadCollector", "MountedComponent", "HeadInput"
] as const;

const SECURITY = [
  "BLOCKED_DYNAMIC_TAGS", "createTrustedHtml", "decodeCssEscapes", "formatSrcsetCandidates", "frozenSet",
  "getSanitizerProvider", "isAsciiWhitespace", "isBlockedDynamicTag", "isSafeUrl", "isTrustedHtml",
  "normalizeStylePropertyName", "parseSrcsetCandidates", "setDynamicStyleProperty",
  "setSafeSrcset", "setSafeStyleObject", "setSafeStyleProperty", "setSafeUrlAttribute",
  "setSanitizerProvider", "setTrustedHtml", "setTrustedInnerHtml", "validateAndCommitSrcset",
  "validateDynamicCssValue", "validateSafeUrl", "validateStylePropertyValue", "SanitizerProvider"
] as const;

const PERMISSIONS = [
  "AbilityBuilder", "Can", "CanAny", "Cannot", "ElseCan", "ForbiddenError",
  "PermissionContext", "PermissionProvider", "PureAbility", "SUBJECT_TYPE_KEY",
  "createAbility", "defineAbility", "definePolicy", "detectSubjectType", "subject",
  "useAbility", "__mixCanAny", "Ability", "Action", "CanProps"
] as const;

const FORMS = [
  "createForm", "validators", "FormController", "FormConfig", "FieldController", "ValidatorFn"
] as const;

const ORIGINS = new Map<string, RuntimeEntry>();
for (const name of CORE) ORIGINS.set(name, "core");
for (const name of DOM) ORIGINS.set(name, "dom");
for (const name of SECURITY) ORIGINS.set(name, "security");
for (const name of ["fromAbortSignal", "toAbortSignal"]) ORIGINS.set(name, "platform");
for (const name of ["AnyElement", "ElementOf", "SvgElementOf", "VerifyKey", "VerifyProps", "VerifyRef"]) {
  ORIGINS.set(name, "typecheck");
}
for (const name of PERMISSIONS) ORIGINS.set(name, "permissions");
for (const name of FORMS) ORIGINS.set(name, "forms");

// Generated code uses deep entry points so a counter does not vendor hydration,
// head management, auth, or directive helpers it never uses.
const DEEP: Record<string, string> = {
  signal: "core/primitives", createSignal: "core/primitives", computed: "core/primitives",
  createMemo: "core/primitives", createEffect: "core/primitives", isSignal: "core/primitives",
  batch: "core/scheduler", onCleanup: "core/owner", onMount: "core/owner", createRoot: "core/owner",
  createRef: "core/resource", createResource: "core/resource", withComponentProps: "core/resource",
  defineProps: "core/resource", createCancellationSource: "core/cancellation",
  createContext: "core/context", useContext: "core/context", provideContext: "core/context",
  setContext: "core/context", getContext: "core/context",
  createTrustedHtml: "security/trusted-html", setSanitizerProvider: "security/trusted-html",
  createElement: "dom/nodes", createSvgElement: "dom/nodes", createTextNode: "dom/nodes",
  createComment: "dom/nodes", setText: "dom/nodes", insertNode: "dom/nodes",
  setAttribute: "dom/attributes", addEventListener: "dom/attributes", bindRef: "dom/attributes",
  bindValue: "dom/attributes", bindChecked: "dom/attributes", injectStylesheet: "dom/styles",
  createConditional: "dom/control-flow", createDynamicElement: "dom/control-flow",
  renderSlot: "dom/control-flow", createAwaitBlock: "dom/control-flow",
  createKeyedEach: "dom/reconciler", mountComponent: "dom/mount", mount: "dom/mount",
  hmrSeedSignal: "dom/hot/index", hmrTrackSignal: "dom/hot/index",
  hmrSwapComponent: "dom/hot/index", getActiveInstanceKey: "dom/hot/index",
  createErrorBoundary: "dom/error-boundary", setRootErrorConfig: "dom/error-boundary",
  KeepAlive: "dom/keep-alive", createKeepAlive: "dom/keep-alive"
};
for (const [name, entry] of Object.entries(DEEP)) ORIGINS.set(name, entry);
for (const name of [...ORIGINS.keys()]) {
  if (name.startsWith("__mix") && name !== "__mixCanAny") ORIGINS.set(name, "dom/directives/contract");
  if (["AuthContext", "AuthProvider", "createAuth", "useAuth"].includes(name)) {
    ORIGINS.set(name, "dom/directives/contract");
  }
}

export function runtimeEntryForSymbol(specifier: string): RuntimeEntry | undefined {
  const base = specifier.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]?.trim();
  return base ? ORIGINS.get(base) : undefined;
}

export function runtimeSpecifierForEntry(
  runtimeImportPath: string,
  entry: RuntimeEntry | undefined
): string {
  if (!entry) return runtimeImportPath;
  if (entry === "permissions") return "@dotmix/permissions";
  if (entry === "forms") return "@dotmix/forms";
  if (runtimeImportPath === "@dotmix/runtime") return `@dotmix/runtime/${entry}`;
  if (runtimeImportPath.endsWith("/index.js")) {
    return `${runtimeImportPath.slice(0, -"/index.js".length)}/${entry}${entry.includes("/") ? ".js" : "/index.js"}`;
  }
  return `${runtimeImportPath.replace(/\/$/, "")}/${entry}`;
}

export function groupRuntimeImports(
  specifiers: readonly string[],
  runtimeImportPath: string
): string[] {
  const groups = new Map<string, string[]>();
  for (const specifier of specifiers) {
    const target = runtimeSpecifierForEntry(
      runtimeImportPath,
      runtimeEntryForSymbol(specifier)
    );
    const group = groups.get(target) ?? [];
    if (!group.includes(specifier)) group.push(specifier);
    groups.set(target, group);
  }
  return [...groups.entries()].map(
    ([target, names]) => `import { ${names.join(", ")} } from ${JSON.stringify(target)};`
  );
}

/**
 * Rewrite named imports from the runtime root to their owning entry points.
 * Unknown symbols stay on the root, so this never invents an origin.
 */
export function rewriteRuntimeRootImports(code: string, runtimeImportPath: string): string {
  return code.replace(
    /\b(import|export)(\s+type)?\s*\{([^}]*)\}\s*from\s*(["'])@dotmix\/runtime\4\s*;?/g,
    (_whole, kind: string, typeOnly: string | undefined, body: string) => {
      const groups = new Map<string, string[]>();
      for (const raw of body.split(",")) {
        const specifier = raw.trim();
        if (!specifier) continue;
        const target = runtimeSpecifierForEntry(
          runtimeImportPath,
          runtimeEntryForSymbol(specifier)
        );
        const group = groups.get(target) ?? [];
        group.push(specifier);
        groups.set(target, group);
      }
      return [...groups.entries()]
        .map(([target, names]) => `${kind}${typeOnly ?? ""} { ${names.join(", ")} } from ${JSON.stringify(target)};`)
        .join("\n");
    }
  );
}
