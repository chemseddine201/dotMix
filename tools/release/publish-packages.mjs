/* global process, console */
// Publish every public @dotmix/* package with one command:
//
//   npm run publish:packages
//
// The root workspace also contains the private editor extension, so a plain
// `npm publish --workspaces` fails on that private package, and publishing
// without building first ships whatever stale dist/ happens to be on disk.
// This script builds fresh output first (the build cleans dist/ before
// compiling), then publishes only the non-private packages under packages/.
// Extra arguments are forwarded to `npm publish`, so
// `npm run publish:packages -- --dry-run` rehearses the whole release.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(scriptDirectory, "..", "..");

/** Names of the publishable (non-private) packages under packages/, sorted. */
export function publishableWorkspaces(root = workspaceRoot) {
  const packagesRoot = path.join(root, "packages");
  const names = [];
  for (const directoryName of fs.readdirSync(packagesRoot).sort()) {
    const manifestPath = path.join(packagesRoot, directoryName, "package.json");
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (!manifest.private) names.push(manifest.name);
  }
  return names.sort();
}

/** The exact `npm publish` argument list for the given workspaces. */
export function publishArguments(workspaces, extraArguments = []) {
  return [
    "publish",
    "--access",
    "public",
    ...workspaces.map((name) => `--workspace=${name}`),
    ...extraArguments
  ];
}

function runNpm(arguments_, root) {
  const result = spawnSync("npm", arguments_, {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32"
  });
  if (result.status !== 0) {
    throw new Error(`npm ${arguments_.join(" ")} failed with exit code ${result.status}`);
  }
}

export function publishPackages(root = workspaceRoot, extraArguments = []) {
  const workspaces = publishableWorkspaces(root);
  if (workspaces.length === 0) throw new Error("No publishable packages found under packages/.");
  runNpm(["run", "build"], root);
  runNpm(publishArguments(workspaces, extraArguments), root);
  return workspaces;
}

const isDirectExecution =
  process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  try {
    const published = publishPackages(workspaceRoot, process.argv.slice(2));
    console.log(`Published ${published.length} package(s): ${published.join(", ")}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
