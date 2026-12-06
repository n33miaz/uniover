import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Falha quando `cli.analytics` não é `false`: sem isso, o Angular CLI pergunta sobre
// telemetria e, sem terminal interativo, espera o tempo limite do prompt a cada comando.
export function checkCliAnalytics(angularJsonText) {
  let config;
  try {
    config = JSON.parse(angularJsonText);
  } catch (error) {
    return `angular.json inválido: ${error.message}`;
  }
  if (config?.cli?.analytics !== false) {
    return 'angular.json: "cli.analytics" deve ser false (o Angular CLI pergunta sobre telemetria e trava execuções sem terminal).';
  }
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = new URL('../angular.json', import.meta.url);
  const problem = checkCliAnalytics(readFileSync(file, 'utf8'));
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
}
