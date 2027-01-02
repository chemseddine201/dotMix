/* global process, console */
// Docs credibility gate: the first thing a new developer reads must agree with
// the packages in this repository. Version pins in README examples, the stated
// release status, and the 60-second counter example are checked mechanically
// so a release cannot ship with stale onboarding instructions.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentFileDirectory = path.dirname(fileURLToPath(import.meta.url));
const defaultWorkspaceRoot = path.resolve(currentFileDirectory, '..', '..');

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

export function checkDocsConsistency(workspaceRoot = defaultWorkspaceRoot) {
  const problems = [];
  const rootManifest = readJson(path.join(workspaceRoot, 'package.json'));
  const releaseVersion = rootManifest.version;

  const packagesRoot = path.join(workspaceRoot, 'packages');
  for (const directoryName of fs.readdirSync(packagesRoot).sort()) {
    const manifestPath = path.join(packagesRoot, directoryName, 'package.json');
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = readJson(manifestPath);
    if (!manifest.private && manifest.version !== releaseVersion) {
      problems.push(
        `${manifest.name} is ${manifest.version}, expected release ${releaseVersion}`
      );
    }
  }

  for (const readmeName of ['README.md', 'README.ar.md']) {
    const readme = fs.readFileSync(path.join(workspaceRoot, readmeName), 'utf8');
    for (const match of readme.matchAll(/@dotmix\/cli@(\d+\.\d+\.\d+)/g)) {
      if (match[1] !== releaseVersion) {
        problems.push(
          `${readmeName} pins @dotmix/cli@${match[1]}, expected ${releaseVersion}`
        );
      }
    }
    if (!readme.includes(releaseVersion)) {
      problems.push(`${readmeName} does not state release ${releaseVersion}`);
    }
    for (const requiredSnippet of [
      'mix create my-app --template minimal --ts --css',
      'import { signal } from "@dotmix/runtime/core";',
      'const count = signal<number>(0);',
      'Count: {count()}'
    ]) {
      if (!readme.includes(requiredSnippet)) {
        problems.push(`${readmeName} is missing 60-second example snippet: ${requiredSnippet}`);
      }
    }
  }

  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = checkDocsConsistency();
  if (problems.length > 0) {
    console.error('Docs consistency check failed:');
    for (const problem of problems) console.error(`- ${problem}`);
    process.exitCode = 1;
  } else {
    console.log('Docs consistency check passed.');
  }
}
