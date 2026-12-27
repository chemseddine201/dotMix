/* global process, console */
// Strip comments from built JavaScript only, so declarations keep their JSDoc.
//
// tsconfig.base.json used to set removeComments, which strips comments from the emitted .d.ts
// as well as the .js: published types lost every JSDoc block. TypeScript has no option to keep
// comments in declarations only, so the build now emits both with comments and this step removes
// them from packages/*/dist and editors/*/dist JavaScript afterwards (root `npm run build`).
//
// Removal is parser-guided (comment ranges from the TypeScript AST), so comment-like text in
// strings, template literals and regex literals is never touched. A removed comment keeps its
// newlines, so line numbers in the shipped .js.map stay exact; columns only shift where a block
// comment sat before code on the same line. The shebang, `//!` / `/*!` important comments and
// the sourceMappingURL trailer are preserved. Running it twice changes nothing.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(scriptDirectory, "..", "..");

function isPreserved(commentText) {
  return (
    commentText.startsWith("//# sourceMappingURL=") ||
    commentText.startsWith("//!") ||
    commentText.startsWith("/*!")
  );
}

/** Every comment range in a JavaScript source text, in order, duplicates removed. */
export function commentRanges(text, fileName = "module.js") {
  const sourceFile = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const rangesByStart = new Map();
  const stack = [sourceFile];
  while (stack.length > 0) {
    const node = stack.pop();
    const leading = ts.getLeadingCommentRanges(text, node.getFullStart()) ?? [];
    const trailing = ts.getTrailingCommentRanges(text, node.getEnd()) ?? [];
    for (const range of [...leading, ...trailing]) rangesByStart.set(range.pos, range);
    for (const child of node.getChildren(sourceFile)) stack.push(child);
  }
  return [...rangesByStart.values()].sort((a, b) => a.pos - b.pos);
}

/** The same JavaScript with comments removed and line numbers preserved. */
export function stripJsComments(text, fileName = "module.js") {
  const ranges = commentRanges(text, fileName).filter(
    (range) => !isPreserved(text.slice(range.pos, range.end))
  );
  if (ranges.length === 0) return text;
  let result = "";
  let cursor = 0;
  for (const range of ranges) {
    // A comment alone on its line takes its indentation with it; a trailing comment takes the
    // spaces before it. Both edits stay outside any string: ranges come from the parser.
    let start = range.pos;
    while (start > cursor && (text[start - 1] === " " || text[start - 1] === "\t")) start -= 1;
    const before = text.slice(cursor, start);
    const comment = text.slice(range.pos, range.end);
    const newlines = comment.replace(/[^\n]/g, "");
    // Spaces after a same-line comment go with it, unless that would merge two tokens
    // (word characters, or `+`/`-` pairs as in `a-/*x*/-b`), where one space stays.
    let end = range.end;
    let separator = "";
    if (newlines === "") {
      while (text[end] === " " || text[end] === "\t") end += 1;
      const after = text[end] ?? "";
      const mergesTokens =
        (/[\w$]$/.test(before) && /[\w$]/.test(after)) ||
        (before.endsWith("+") && after === "+") ||
        (before.endsWith("-") && after === "-");
      if (mergesTokens) separator = " ";
      else if (!/[([]$/.test(before) && !before.endsWith("${")) end = range.end;
    }
    result += before + newlines + separator;
    cursor = end;
  }
  return result + text.slice(cursor);
}

function listJavaScriptFiles(directory) {
  const files = [];
  if (!fs.existsSync(directory)) return files;
  const stack = [directory];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(entryPath);
      else if (entry.isFile() && entry.name.endsWith(".js")) files.push(entryPath);
    }
  }
  return files.sort();
}

/** Strip every built .js under packages/ and editors/; returns how many files changed. */
export function stripBuiltJavaScript(root = workspaceRoot) {
  let changed = 0;
  for (const group of ["packages", "editors"]) {
    const groupDirectory = path.join(root, group);
    if (!fs.existsSync(groupDirectory)) continue;
    for (const name of fs.readdirSync(groupDirectory).sort()) {
      for (const file of listJavaScriptFiles(path.join(groupDirectory, name, "dist"))) {
        const text = fs.readFileSync(file, "utf8");
        const stripped = stripJsComments(text, file);
        if (stripped !== text) {
          fs.writeFileSync(file, stripped, "utf8");
          changed += 1;
        }
      }
    }
  }
  return changed;
}

const isDirectExecution =
  process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  console.log(`Stripped comments from ${stripBuiltJavaScript()} built JavaScript file(s); .d.ts JSDoc kept.`);
}
