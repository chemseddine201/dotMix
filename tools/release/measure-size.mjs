/* global process, console */
// Size gate (owner decision D1, 2026-12-27): the JavaScript gzip budget is the only enforced
// limit. The total distribution size (JS + .d.ts + source maps) is still measured, printed in
// the table above the verdict, and reported when it passes the recorded total, but it never
// fails the check: declarations and maps are documentation/debug weight, not shipped code cost.
// JavaScript budget limits in size-budgets.json are unchanged by this decision.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const currentFileDirectory = path.dirname(fileURLToPath(import.meta.url));
const workspaceRootDirectory = path.resolve(currentFileDirectory, '..', '..');
const packagesRootDirectory = path.join(workspaceRootDirectory, 'packages');
const budgetFilePath = path.join(currentFileDirectory, 'size-budgets.json');

function listDistributionFiles(directoryPath) {
  const discoveredFilePaths = [];
  if (!fs.existsSync(directoryPath)) {
    return discoveredFilePaths;
  }
  const directoryEntries = fs.readdirSync(directoryPath, { withFileTypes: true });
  for (const entryItem of directoryEntries) {
    const entryAbsolutePath = path.join(directoryPath, entryItem.name);
    if (entryItem.isDirectory()) {
      discoveredFilePaths.push(...listDistributionFiles(entryAbsolutePath));
    } else if (entryItem.isFile()) {
      discoveredFilePaths.push(entryAbsolutePath);
    }
  }
  return discoveredFilePaths;
}

export function measureAllPackageSizes() {
  const packageFolderNames = fs
    .readdirSync(packagesRootDirectory)
    .filter((directoryName) => {
      const packagePath = path.join(packagesRootDirectory, directoryName);
      return fs.statSync(packagePath).isDirectory();
    })
    .sort();

  const measurementRecords = [];

  for (const folderName of packageFolderNames) {
    const packageDirectoryPath = path.join(packagesRootDirectory, folderName);
    const packageManifestPath = path.join(packageDirectoryPath, 'package.json');
    const distributionDirectoryPath = path.join(packageDirectoryPath, 'dist');

    if (!fs.existsSync(packageManifestPath) || !fs.existsSync(distributionDirectoryPath)) {
      continue;
    }

    const packageManifestContent = JSON.parse(
      fs.readFileSync(packageManifestPath, 'utf8')
    );
    const packageName = packageManifestContent.name;
    const isPrivatePackage = Boolean(packageManifestContent.private);

    if (isPrivatePackage) {
      continue;
    }

    const distributionFilePaths = listDistributionFiles(distributionDirectoryPath);

    let totalRawBytes = 0;
    let totalGzipBytes = 0;
    let javaScriptFileCount = 0;
    let javaScriptRawBytes = 0;
    let javaScriptGzipBytes = 0;

    for (const filePath of distributionFilePaths) {
      const fileBuffer = fs.readFileSync(filePath);
      const compressedBuffer = zlib.gzipSync(fileBuffer, { level: 9 });

      totalRawBytes += fileBuffer.length;
      totalGzipBytes += compressedBuffer.length;

      const isJavaScriptFile = filePath.endsWith('.js') || filePath.endsWith('.mjs');
      if (isJavaScriptFile) {
        javaScriptFileCount += 1;
        javaScriptRawBytes += fileBuffer.length;
        javaScriptGzipBytes += compressedBuffer.length;
      }
    }

    measurementRecords.push({
      directoryName: folderName,
      packageName,
      version: packageManifestContent.version,
      totalFileCount: distributionFilePaths.length,
      totalRawBytes,
      totalGzipBytes,
      totalGzipKilobytes: Number((totalGzipBytes / 1024).toFixed(2)),
      javaScriptFileCount,
      javaScriptRawBytes,
      javaScriptGzipBytes,
      javaScriptGzipKilobytes: Number((javaScriptGzipBytes / 1024).toFixed(2))
    });
  }

  return measurementRecords;
}

export function generateBudgetsPayload(measurementRecords) {
  const budgetsRecord = {};
  for (const record of measurementRecords) {
    budgetsRecord[record.packageName] = {
      directoryName: record.directoryName,
      version: record.version,
      measuredRawBytes: record.totalRawBytes,
      measuredGzipBytes: record.totalGzipBytes,
      measuredJavaScriptGzipBytes: record.javaScriptGzipBytes,
      budgetGzipBytes: record.totalGzipBytes,
      budgetJavaScriptGzipBytes: record.javaScriptGzipBytes
    };
  }
  return budgetsRecord;
}

/**
 * Budget entries that measured nothing used to pass silently: a package whose dist/ is missing
 * (broken or skipped build), a budget whose package was removed or renamed, or a budget for a
 * package that became private. Each is now a violation, as is a measured dist/ without JavaScript.
 */
export function findUnmeasuredBudgets(measurementRecords, registeredBudgets, packagesRootOverride) {
  const packagesRoot = packagesRootOverride || packagesRootDirectory;
  const measuredNames = new Set(measurementRecords.map((record) => record.packageName));
  const problems = [];
  for (const [packageName, packageBudget] of Object.entries(registeredBudgets)) {
    if (measuredNames.has(packageName)) continue;
    const directoryPath = path.join(packagesRoot, String(packageBudget.directoryName ?? ''));
    const manifestPath = path.join(directoryPath, 'package.json');
    let reason;
    if (!packageBudget.directoryName || !fs.existsSync(manifestPath)) {
      reason = `Stale budget: no package at packages/${packageBudget.directoryName ?? '?'}`;
    } else {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (manifest.name !== packageName) reason = `Stale budget: packages/${packageBudget.directoryName} is now ${manifest.name}`;
      else if (manifest.private) reason = 'Budget for a private package (never measured)';
      else reason = 'Budgeted package has no dist/ (not built?)';
    }
    problems.push({ packageName, reason });
  }
  for (const record of measurementRecords) {
    if (record.javaScriptFileCount === 0) {
      problems.push({ packageName: record.packageName, reason: 'dist/ contains no JavaScript (broken build?)' });
    }
  }
  return problems;
}

export function checkSizesAgainstBudget(measurementRecords, budgetFilePathOverride, packagesRootOverride) {
  const targetBudgetPath = budgetFilePathOverride || budgetFilePath;
  if (!fs.existsSync(targetBudgetPath)) {
    throw new Error(`Size budgets definition file not found at: ${targetBudgetPath}`);
  }

  const registeredBudgets = JSON.parse(fs.readFileSync(targetBudgetPath, 'utf8'));
  const budgetViolations = [...findUnmeasuredBudgets(measurementRecords, registeredBudgets, packagesRootOverride)];
  // Report-only (D1): totals past the recorded total budget, surfaced but never a failure.
  const totalOverages = [];

  for (const currentRecord of measurementRecords) {
    const packageBudget = registeredBudgets[currentRecord.packageName];
    if (!packageBudget) {
      budgetViolations.push({
        packageName: currentRecord.packageName,
        reason: 'Unregistered package in size budgets'
      });
      continue;
    }

    const recordedTotalGzipBytes = packageBudget.budgetGzipBytes;
    if (recordedTotalGzipBytes !== undefined && currentRecord.totalGzipBytes > recordedTotalGzipBytes) {
      totalOverages.push({
        packageName: currentRecord.packageName,
        measuredGzipBytes: currentRecord.totalGzipBytes,
        budgetGzipBytes: recordedTotalGzipBytes,
        excessBytes: currentRecord.totalGzipBytes - recordedTotalGzipBytes
      });
    }
    const maximumAllowedJavaScriptGzipBytes = packageBudget.budgetJavaScriptGzipBytes;
    if (maximumAllowedJavaScriptGzipBytes === undefined) {
      // The JS budget is the gate (D1); a package without one would pass unmeasured.
      budgetViolations.push({
        packageName: currentRecord.packageName,
        reason: 'Missing JavaScript gzip budget'
      });
    } else if (currentRecord.javaScriptGzipBytes > maximumAllowedJavaScriptGzipBytes) {
      budgetViolations.push({
        packageName: currentRecord.packageName,
        measuredGzipBytes: currentRecord.javaScriptGzipBytes,
        budgetGzipBytes: maximumAllowedJavaScriptGzipBytes,
        excessBytes: currentRecord.javaScriptGzipBytes - maximumAllowedJavaScriptGzipBytes,
        reason: 'Exceeded JavaScript gzip budget'
      });
    }
  }

  return {
    passed: budgetViolations.length === 0,
    violations: budgetViolations,
    totalOverages
  };
}

function printMeasurementTable(measurementRecords) {
  console.log('\n=== Publishable Package Distribution Sizes (Gzip) ===\n');
  console.log(
    'Package'.padEnd(28) +
      'Files'.padStart(7) +
      'Raw (B)'.padStart(12) +
      'Gzip (B)'.padStart(12) +
      'Gzip (KB)'.padStart(12) +
      'JS Gzip (B)'.padStart(14)
  );
  console.log('-'.repeat(85));

  for (const record of measurementRecords) {
    console.log(
      record.packageName.padEnd(28) +
        String(record.totalFileCount).padStart(7) +
        String(record.totalRawBytes).padStart(12) +
        String(record.totalGzipBytes).padStart(12) +
        String(record.totalGzipKilobytes).padStart(12) +
        String(record.javaScriptGzipBytes).padStart(14)
    );
  }
  console.log('-'.repeat(85));
}

async function runCliEntrypoint() {
  const commandArguments = process.argv.slice(2);
  const isCheckMode = commandArguments.includes('--check');
  const isUpdateMode = commandArguments.includes('--update');

  const measurementRecords = measureAllPackageSizes();
  printMeasurementTable(measurementRecords);

  if (isCheckMode) {
    console.log(`\nVerifying JavaScript sizes against ${budgetFilePath} (total distribution size is report-only, D1)...`);
    const checkOutcome = checkSizesAgainstBudget(measurementRecords);
    for (const overage of checkOutcome.totalOverages) {
      console.log(
        ` - ${overage.packageName}: total distribution gzip ${overage.measuredGzipBytes} B is +${overage.excessBytes} B over the recorded total ${overage.budgetGzipBytes} B (report only)`
      );
    }
    if (!checkOutcome.passed) {
      console.error('\nERROR: Package bundle size budget violation detected!');
      for (const violation of checkOutcome.violations) {
        console.error(
          violation.excessBytes === undefined
            ? ` - ${violation.packageName}: ${violation.reason}`
            : ` - ${violation.packageName}: ${violation.reason}: measured ${violation.measuredGzipBytes} B exceeds budget ${violation.budgetGzipBytes} B (+${violation.excessBytes} B)`
        );
      }
      process.exit(1);
    }
    console.log('SUCCESS: All packages are within registered JavaScript size budgets.');
    return;
  }

  if (isUpdateMode || !fs.existsSync(budgetFilePath)) {
    const budgetsPayload = generateBudgetsPayload(measurementRecords);
    fs.writeFileSync(
      budgetFilePath,
      JSON.stringify(budgetsPayload, null, 2) + '\n',
      'utf8'
    );
    console.log(`\nRecorded measured size budgets into ${budgetFilePath}`);
  }
}

const isDirectExecution =
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  runCliEntrypoint().catch((executionError) => {
    console.error('Measurement execution failed:', executionError);
    process.exit(1);
  });
}
