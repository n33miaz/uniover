const SW_URL = '/sw.js';

/** O pedaço da API de Trusted Types usado aqui (a `lib.dom` do TypeScript ainda não a descreve). */
interface ScriptUrlPolicy {
  createScriptURL(url: string): unknown;
}
interface ScriptUrlPolicyFactory {
  createPolicy(name: string, rules: { createScriptURL(url: string): string }): ScriptUrlPolicy;
}

// O navegador só aceita um `createPolicy` por nome e por página, e o registro pode ser tentado de novo.
const policies = new WeakMap<ScriptUrlPolicyFactory, ScriptUrlPolicy>();

/** `/sw.js` aprovado pela política `uniover#sw` (ADR 0014); sem Trusted Types no navegador, o texto puro. */
function serviceWorkerUrl(win: Window): string {
  const factory = (win as { trustedTypes?: ScriptUrlPolicyFactory }).trustedTypes;
  if (!factory) return SW_URL;
  let policy = policies.get(factory);
  if (!policy) {
    policy = factory.createPolicy('uniover#sw', {
      createScriptURL: (url) => {
        if (url !== SW_URL) throw new TypeError(`uniover#sw: ${url}`);
        return url;
      },
    });
    policies.set(factory, policy);
  }
  return policy.createScriptURL(SW_URL) as string;
}

/**
 * Registra o service worker no escopo raiz. Só em produção: em desenvolvimento um SW em cache atrapalha o
 * recarregamento ao vivo e esconde erros. Quem chama trata uma falha sem derrubar o app e pode tentar de novo quando a
 * conexão voltar. `updateViaCache: 'none'`: a busca de versão nova sempre pergunta ao servidor (nunca ao cache HTTP).
 */
export async function registerServiceWorker(
  win: Window,
  production: boolean,
): Promise<ServiceWorkerRegistration | undefined> {
  if (!production || !('serviceWorker' in win.navigator)) return undefined;
  return win.navigator.serviceWorker.register(serviceWorkerUrl(win), {
    scope: '/',
    updateViaCache: 'none',
  });
}
