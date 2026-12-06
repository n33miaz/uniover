// Fails when `cli.analytics` in angular.json is missing or not `false`. Without it every Angular CLI command asks an
// interactive question about usage analytics, and an unattended `ng test` waits for the prompt timeout before it starts.
// Run by `npm run lint`; prints one line per problem and exits non-zero when there is any.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function checkCliAnalytics(config) {
  if (config?.cli?.analytics === false) return [];
  return [
    'angular.json: "cli.analytics" must be false so the Angular CLI never asks the analytics question',
  ];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = fileURLToPath(new URL('../angular.json', import.meta.url));
  const problems = checkCliAnalytics(JSON.parse(readFileSync(file, 'utf8')));
  for (const problem of problems) console.error(problem);
  process.exit(problems.length ? 1 : 0);
}
