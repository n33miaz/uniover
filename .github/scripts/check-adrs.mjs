import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ADR_NUMBER = /^(\d{4})-.+\.md$/;

function stripCodeFences(text) {
  let inFence = false;
  return text
    .split(/\r?\n/)
    .filter((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence;
        return false;
      }
      return !inFence;
    })
    .join('\n')
    .replace(/`[^`\n]*`/g, '');
}

function markdownTargets(text) {
  const targets = [];
  const markdownLink = /!?\[[^\]]*\]\(\s*(?:<([^>]+)>|([^)\s]+))(?:\s+["'][^"']*["'])?\s*\)/g;
  const htmlLink = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>/gi;

  for (const match of text.matchAll(markdownLink)) {
    targets.push(match[1] || match[2]);
  }
  for (const match of text.matchAll(htmlLink)) {
    targets.push(match[1]);
  }
  return targets;
}

function isRelativeTarget(target) {
  return target
    && !target.startsWith('#')
    && !target.startsWith('/')
    && !/^[a-z][a-z\d+.-]*:/i.test(target)
    && !target.startsWith('//');
}

export function checkAdrs(root) {
  const adrDirectory = path.resolve(root);
  const readme = path.join(adrDirectory, 'README.md');
  const issues = [];

  if (!fs.existsSync(readme) || !fs.statSync(readme).isFile()) {
    return ['adr/README.md does not exist'];
  }

  const markdownFiles = fs.readdirSync(adrDirectory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
    .map((entry) => path.join(adrDirectory, entry.name));

  for (const file of markdownFiles) {
    const text = stripCodeFences(fs.readFileSync(file, 'utf8'));
    for (const rawTarget of markdownTargets(text)) {
      if (!isRelativeTarget(rawTarget)) continue;

      const target = rawTarget.split('#', 1)[0].split('?', 1)[0];
      if (!target) continue;

      let decoded;
      try {
        decoded = decodeURIComponent(target);
      } catch {
        decoded = target;
      }

      const resolved = path.resolve(path.dirname(file), decoded);
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        issues.push(`${path.relative(root, file)}: broken relative link ${rawTarget}`);
      }
    }
  }

  const adrFiles = fs.readdirSync(adrDirectory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && ADR_NUMBER.test(entry.name) && entry.name !== '0000-template.md')
    .map((entry) => entry.name);

  const byNumber = new Map();
  for (const name of adrFiles) {
    const number = ADR_NUMBER.exec(name)[1];
    const names = byNumber.get(number) || [];
    names.push(name);
    byNumber.set(number, names);
  }
  for (const [number, names] of byNumber) {
    if (names.length > 1) {
      issues.push(`duplicate ADR number ${number}: ${names.join(', ')}`);
    }
  }

  const readmeText = stripCodeFences(fs.readFileSync(readme, 'utf8'));
  const indexed = new Set(
    markdownTargets(readmeText)
      .filter(isRelativeTarget)
      .map((target) => target.split('#', 1)[0].split('?', 1)[0])
      .map((target) => {
        try {
          return path.basename(decodeURIComponent(target));
        } catch {
          return path.basename(target);
        }
      })
      .filter((name) => ADR_NUMBER.test(name)),
  );

  for (const name of adrFiles) {
    if (!indexed.has(name)) {
      issues.push(`ADR ${name} is missing from adr/README.md`);
    }
  }

  return issues;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const root = path.resolve(process.argv[2] || 'adr');
  const issues = checkAdrs(root);
  if (issues.length > 0) {
    console.error(`ADR index check failed (${root}):`);
    for (const issue of issues) console.error(`- ${issue}`);
    process.exitCode = 1;
  } else {
    console.log(`ADR index check passed (${root}).`);
  }
}
