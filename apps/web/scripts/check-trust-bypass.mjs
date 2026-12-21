import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// Scan application source for calls that bypass Angular sanitization and keep
// DomSanitizer in the bundle (ZAP alert 10110). Angular defines these methods itself.
const BYPASS_CALL = /\bbypassSecurityTrust[A-Za-z]*\s*\(/g;

export function findTrustBypass(fileName, text) {
  const problems = [];
  for (const match of text.matchAll(BYPASS_CALL)) {
    const line = text.slice(0, match.index).split('\n').length;
    problems.push(`${fileName}:${line}: ${match[0].replace(/\s*\($/, '')}`);
  }
  return problems;
}

function sourceFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(path));
    else if (/\.(ts|html)$/.test(entry.name) && !entry.name.endsWith('.spec.ts')) files.push(path);
  }
  return files;
}

export function checkAppSource(srcDir) {
  return sourceFiles(srcDir).flatMap((file) =>
    findTrustBypass(relative(srcDir, file).replaceAll('\\', '/'), readFileSync(file, 'utf8')),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = checkAppSource(fileURLToPath(new URL('../src', import.meta.url)));
  if (problems.length > 0) {
    console.error('Calls to bypassSecurityTrust* in application source:');
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
}
