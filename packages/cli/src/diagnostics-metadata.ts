/**
 * @dotmix/cli/diagnostics-metadata — Message/hint metadata for every diagnostic code.
 *
 * Moved from @dotmix/diagnostics in 0.6.0: the CLI is the only consumer of the
 * message/hint texts, so the diagnostics core ships codes and spans only.
 *
 * One row per code: code, family, message, hint (tab-separated). Families: `d` directive,
 * `c` core (also in the general record), `g` general only. Severity follows the code prefix:
 * MIX_WARN_* and MIX_SSR_* warn, everything else is an error. Messages follow
 * spec/DIAGNOSTICS.md; hints say what to change.
 */

import type { DiagnosticCode, DiagnosticSeverity } from "@dotmix/diagnostics";

export interface DiagnosticMetadata {
  readonly code: DiagnosticCode;
  readonly severity: DiagnosticSeverity;
  readonly message: string;
  readonly hint: string;
}

const METADATA_ROWS: readonly string[] = [
  "MIX_ERR_PARSE_SYNTAX\tc\tLexical, expression-boundary or syntax error in a .mix / .tix template, script or style.\tLook at the marked position: check for an unbalanced brace, quote or parenthesis, a misspelled block keyword, or invalid CSS near it.",
  "MIX_ERR_UNCLOSED_TAG\tc\tMismatched or unclosed HTML element, component or <{~expr}> dynamic element tag.\tClose every element with its matching end tag (or use '/>' for a self-closing tag); a dynamic element must close with the same {~expr} it opened with.",
  "MIX_ERR_CSS_FORBIDDEN_IMPORT\tc\t'@import' is forbidden in component <style> blocks.\tImport the stylesheet from the component script (import './styles.css') or a global stylesheet instead of using @import inside <style>.",
  "MIX_ERR_CSS_FORBIDDEN_CHARSET\tc\t'@charset' is forbidden in component <style> blocks.\tRemove the @charset rule; component styles are always UTF-8.",
  "MIX_ERR_DUPLICATE_KEY\tg\tDuplicate key encountered during keyed list reconciliation.\tEnsure every item produces a unique key in the explicit key expression.",
  "MIX_ERR_INVALID_KEY\tg\tExplicit list key must be a string, finite number, or symbol.\tReturn a unique primitive property from the key expression, e.g. {each (item, idx, item.id) in list}, or omit the key for implicit identity mode.",
  "MIX_WARN_IMPLICIT_DUPLICATE_KEY\tg\tDuplicate key detected in an un-keyed list; disambiguated by occurrence.\tAdd an explicit unique key expression, e.g. {each (item, idx, item.id) in list}, for optimal reconciliation across reorders.",
  "MIX_ERR_UNRESOLVED_IDENTIFIER\tc\tA variable or function referenced in a template expression cannot be resolved in scope.\tDeclare or import the name in the component <script>, check its spelling, or make sure the loop or block variable is in scope at this point.",
  "MIX_ERR_INVALID_PROP_TYPE\tc\tA .tix prop, ref or import violates the type-check contract.\tFix the TypeScript type error reported in the message: pass a value assignable to the declared prop type, or widen the prop's declared type.",
  "MIX_INTERNAL_TYPECHECK\tc\tA .tix projection diagnostic fell inside compiler-generated wrapper code with no user source position.\tThis is a compiler problem, not your code: report it with the component that triggers it. The message carries the underlying TypeScript diagnostic.",
  "MIX_INTERNAL_UNHANDLED_NODE\tc\tInternal compiler error: a compiler stage has no emitter for a template node type.\tThis is a compiler problem, not your code: report it with the component and the node type named in the message. The compiler refuses to drop the node silently.",
  "MIX_ERR_REACTIVE_CYCLE\tc\tRunaway reactive cycle, illegal signal write inside a computed, or a reactive API used outside an active owner scope.\tDo not write signals inside computed(); break the cycle of effects that update each other, and call setContext and similar APIs during component setup.",
  "MIX_SEC_FOREIGN_TRUSTED_HTML\tc\tA raw, forged or unverified HTML value reached the mix-html sink, or the sanitizer provider is missing or invalid.\tCreate HTML with createTrustedHtml() after configuring an application SanitizerProvider via setSanitizerProvider(); never pass plain strings to mix-html.",
  "MIX_SEC_HTML_CONTEXT\tc\tTrusted HTML was injected into an element where it is always forbidden (for example <script> or <iframe>).\tRender the content into an ordinary container element; script and frame elements never accept injected HTML.",
  "MIX_SEC_CSS_PROPERTY\tc\tA dynamic style property, value or URL violates the CSS security policy.\tUse a valid property name and a value without url(), expression() or other blocked constructs; pass style objects with plain string or number values.",
  "MIX_SEC_UNSAFE_URL\tc\tUnsafe URL protocol in a URL attribute or srcset (for example javascript:, vbscript:, data:text/html, data:image/svg+xml).\tUse http(s), mailto, tel, blob, a relative URL, or a data:image URL of an allowed raster type; on the server the attribute is replaced by about:blank.",
  "MIX_WARN_HMR_STALE_CLOSURE\tc\tA method captures an unstabilized lexical closure that hot module replacement cannot refresh.\tRead reactive state through signals or props inside the method instead of capturing values from the enclosing scope.",
  "MIX_SSR_HYDRATION_MISMATCH\tc\tThe server-rendered HTML does not match what the client renders during hydration; the subtree is re-rendered.\tMake the first client render use the same data as the server (no Date.now(), random values or browser-only state in the initial render).",
  "MIX_ERR_PREPROCESSOR_MISSING\tc\tThe stylesheet language is not supported by the built-in CSS preprocessor.\tUse .scss, .sass, .less, .pcss or .css; compile other formats (such as Stylus) to CSS before importing them.",
  "MIX_ERR_ASYNC_RULE_IN_SYNC_CHECK\tc\tAn asynchronous permission rule cannot be evaluated synchronously by ability.can().\tUse ability.canAsync() for rules whose predicate returns a promise, or make the predicate synchronous.",
  "MIX_WARN_LEGACY_CONTROL_FLOW\tc\tDeprecated legacy control-flow syntax ('{#if}...{/if}', '{#each}...{/each}').\tUse '{if ...}...{endif}' and '{each (item, idx) in list}...{endeach}' instead.",
  "MIX_ERR_JSX_LOGICAL_EXPRESSION\tc\tJSX-style inline markup in an expression (for example {cond && <Element />}) is not supported in Mix/Tix templates.\tUse a template block instead: {if cond}<Element />{endif}.",
  "MIX_ERR_DIRECTIVE_ORPHAN_BRANCH\td\tDirective branch marker or component used outside its enclosing parent directive.\tPlace branch directives (<ElseIf>, <Else>, <Empty>, <Case>, <Default>, <ElseCan>) directly inside their matching parent directive.",
  "MIX_ERR_DIRECTIVE_BRANCH_ORDER\td\tInvalid directive branch ordering: <Else> must appear after all <ElseIf> branches and at most once.\tMove <Else> / {else} to the end of the conditional chain and remove duplicate <Else> branches.",
  "MIX_ERR_DIRECTIVE_ELSE_CONFLICT\td\tDirective alternative cannot be specified as both a prop (else/fallback) and a child (<Else>/<Empty>/<ElseCan>).\tKeep either the prop form (e.g. else={...} or fallback={...}) or the child branch element, not both.",
  "MIX_ERR_DIRECTIVE_NOT_COMPILED\td\tCompile-time directive component from @dotmix/runtime/directives was invoked at runtime without compiler lowering.\tUse directive components inside .tix/.mix templates compiled by the Mix compiler, and avoid calling them directly in plain JS/TS.",
  "MIX_ERR_SWITCH_CASE_FORM\td\tInvalid <Case> form: specify exactly one of `is` or `condition`, and do not use `is` when <Switch> has no `on` subject.\tUse either <Case is={...}> with <Switch on={...}> or <Case condition={...}>.",
  "MIX_ERR_SWITCH_STRAY_CONTENT\td\tUnexpected content inside switch directive before the first case branch.\tMove all template content inside a {case}/{default} or <Case>/<Default> branch.",
  "MIX_ERR_SWITCH_DEFAULT_ORDER\td\tSwitch default branch must be the last branch in the switch directive.\tMove {default} / <Default> after all {case} / <Case> branches.",
  "MIX_ERR_LOOP_CONTROL_POSITION\td\t{continue if ...} and {break if ...} must appear at the start of an {each} body before any markup.\tMove {continue if} and {break if} statements above all elements and text inside {each}.",
  "MIX_ERR_FOR_STEP_ZERO\td\t{for} / <For> step value cannot be 0.\tProvide a non-zero step value or omit `step` to use the default (+1 or -1).",
  "MIX_ERR_FOR_RANGE_TOO_LARGE\td\t{for} / <For> range exceeds the maximum allowed 100,000 iterations.\tReduce the loop range or paginate the rendered items.",
  "MIX_ERR_AUTH_PROVIDER_MISSING\td\tAuth directive requires an enclosing <AuthProvider value={auth}>.\tWrap your application root with <AuthProvider value={createAuth(...)}>.",
  "MIX_ERR_AUTH_ROLE_UNSUPPORTED\td\tAuth `role` check requires `hasRole` to be configured on the AuthContract.\tAdd `hasRole(user, role)` to your `createAuth({ guards, hasRole })` configuration.",
  "MIX_ERR_ENV_NOT_STATIC\td\t{env} / <Env is> requires a static string literal or static array of string literals.\tReplace dynamic expressions in `is` with static string literals (e.g. is=\"staging\" or is={[\"staging\", \"preview\"]}).",
  "MIX_ERR_FORM_FIELD_UNKNOWN\td\tForm field name does not exist on the referenced FormController schema.\tCheck the field `name` against the keys defined in `createForm(...)`.",
  "MIX_WARN_MEMO_EMPTY_DEPS\td\tMemo directive has an empty dependency list.\tUse `{once}` or `<Once>` for a static snapshot that never updates.",
  "MIX_ERR_ONCE_WRITE\td\tWriting to a reactive signal inside `{once}` / `<Once>` is not allowed.\tMove signal writes into event handlers or effects outside `{once}`.",
  "MIX_ERR_CONDITIONAL_WITHOUT_BASE\td\tConditional `:if` / `:unless` modifier requires a base attribute or event binding.\tProvide the base attribute or event handler alongside the modifier (e.g. title=\"...\" title:if={cond}).",
  "MIX_ERR_CONDITIONAL_CONFLICT\td\tConflicting `:if` and `:unless` modifiers on the same attribute or event.\tUse either `:if` or `:unless` (with optional `:else`), not both.",
  "MIX_ERR_CONDITIONAL_ELSE_ALONE\td\t`:else` modifier requires a matching `:if`, `:unless`, or `:match` modifier on the same attribute or event.\tAdd `:if`, `:unless`, or `:match` for the same name, or remove `:else`.",
  "MIX_WARN_INERT_INTERACTIVE\td\tConditional click handler on interactive element without `disabled` or `aria-disabled:unless`.\tAdd `disabled={!cond}` or `aria-disabled:unless={cond}` so assistive technologies reflect the inactive state.",
  "MIX_ERR_CONFIG_INVALID\tc\tThe mix.config file is invalid, could not be loaded, or more than one config file exists.\tKeep a single mix.config.(ts|mjs|js) at the project root and fix the field named in the message.",
  "MIX_ERR_IMAGE_PROCESSOR_MISSING\tc\tImage optimization requires the optional peer dependency 'sharp'.\tInstall it with 'npm install sharp', or use placeholder mode on <Picture>.",
  "MIX_ERR_STATIC_BUILD\tc\tThe static build could not complete (for example an image source referenced by a page was not found).\tCheck the path named in the message exists in public/, src/ or the project root, then rebuild."
];

const coreMetadata: DiagnosticMetadata[] = [];
const directiveMetadata: Record<string, DiagnosticMetadata> = {};
const generalMetadata: Record<string, DiagnosticMetadata> = {};
const generalOnlyMetadata: DiagnosticMetadata[] = [];

for (const row of METADATA_ROWS) {
  const [code, family, message, hint] = row.split("\t") as [DiagnosticCode, string, string, string];
  const metadata: DiagnosticMetadata = Object.freeze({
    code,
    severity: code.startsWith("MIX_WARN_") || code.startsWith("MIX_SSR_") ? "warning" : "error",
    message,
    hint
  });
  if (family === "d") {
    directiveMetadata[code] = metadata;
  } else if (family === "c") {
    coreMetadata.push(metadata);
    generalMetadata[code] = metadata;
  } else {
    generalOnlyMetadata.push(metadata);
  }
}
for (const metadata of generalOnlyMetadata) {
  generalMetadata[metadata.code] = metadata;
}

/** Message and hint for every diagnostic code outside the directive family. */
export const CORE_DIAGNOSTIC_METADATA: readonly DiagnosticMetadata[] = Object.freeze(coreMetadata);

export const DIRECTIVE_DIAGNOSTIC_METADATA: Readonly<Record<string, DiagnosticMetadata>> =
  Object.freeze(directiveMetadata);

export const GENERAL_DIAGNOSTIC_METADATA: Readonly<Record<string, DiagnosticMetadata>> =
  Object.freeze(generalMetadata);

export function getDiagnosticMetadata(code: string): DiagnosticMetadata | undefined {
  return DIRECTIVE_DIAGNOSTIC_METADATA[code] ?? GENERAL_DIAGNOSTIC_METADATA[code];
}
