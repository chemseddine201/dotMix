/* global process, console */
// Remove generated build output before compiling.
//
// TypeScript project references are incremental: when a source file is moved
// out of a package (for example permissions and forms leaving
// @dotmix/runtime), `tsc -b` updates the entry points but leaves the old
// emitted files in dist/. Because each package publishes its whole dist/
// directory, those stale files would ship in the tarball. Cleaning every
// generated dist/ and its .tsbuildinfo first makes each build — and therefore
// each publish — contain exactly what the current sources emit.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(scriptDirectory, "..", "..");
const projectGroups = ["packages", "editors", "tools"];

/** Remove dist/ and *.tsbuildinfo for every project under packages/, editors/ and tools/. */
export function cleanBuiltOutput(root = workspaceRoot) {
  let removed = 0;
  for (const group of projectGroups) {
    const groupDirectory = path.join(root, group);
    if (!fs.existsSync(groupDirectory)) continue;
    for (const name of fs.readdirSync(groupDirectory).sort()) {
      const projectDirectory = path.join(groupDirectory, name);
      if (!fs.statSync(projectDirectory).isDirectory()) continue;
      const distDirectory = path.join(projectDirectory, "dist");
      if (fs.existsSync(distDirectory)) {
        fs.rmSync(distDirectory, { recursive: true, force: true });
        removed += 1;
      }
      for (const entry of fs.readdirSync(projectDirectory)) {
        if (entry.endsWith(".tsbuildinfo")) {
          fs.rmSync(path.join(projectDirectory, entry), { force: true });
          removed += 1;
        }
      }
    }
  }
  return removed;
}

const isDirectExecution =
  process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  console.log(`Cleaned ${cleanBuiltOutput()} generated build output path(s).`);
}
