/**
 * A página aberta é da mesma versão que o worker novo? Com a abertura pela rede (ver sw-navigation.ts), a página já nasce na
 * versão nova sob o worker antigo; quando o worker novo assume, recarregar só repetiria a mesma página. A página pergunta ao
 * worker que acabou de assumir se o precache dele tem os scripts de módulo do HTML dela (o nome de cada um carrega o hash do
 * build): tendo todos, a página fica como está. Sem resposta no prazo (worker de uma versão que não entende a mensagem, sem
 * `MessageChannel`), a resposta é "não" e a página recarrega, como antes.
 */
export const SHELL_QUERY_MESSAGE = 'SERVES_SHELL';
export const SHELL_REPLY = 'SHELL';

/** Quanto a página espera o worker dizer se a guarda; passado isso, recarrega. */
export const SHELL_QUERY_TIMEOUT_MS = 1_000;

export interface ShellReply {
  readonly type: typeof SHELL_REPLY;
  readonly serves: boolean;
}

/** Os caminhos (`/main-ABC.js`) de cada entrada do precache, resolvidos contra o endereço do worker. */
export function precachedPaths(
  entries: readonly (string | { readonly url: string })[],
  base: string,
): ReadonlySet<string> {
  const paths = new Set<string>();
  for (const entry of entries) {
    try {
      paths.add(new URL(typeof entry === 'string' ? entry : entry.url, base).pathname);
    } catch {
      // Entrada malformada: não entra na conta.
    }
  }
  return paths;
}

/** No worker: responde pela porta se TODOS os scripts informados estão no precache dele (lista vazia ou inválida: não). */
export function answerShellQuery(
  paths: ReadonlySet<string>,
  scripts: unknown,
  reply: { postMessage(message: ShellReply): void } | undefined,
): void {
  if (!reply) return;
  const valid =
    Array.isArray(scripts) &&
    scripts.length > 0 &&
    scripts.every((script) => typeof script === 'string');
  reply.postMessage({
    type: SHELL_REPLY,
    serves: valid && (scripts as string[]).every((script) => paths.has(script)),
  });
}
