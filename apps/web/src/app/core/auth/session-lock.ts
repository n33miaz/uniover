/**
 * Bloqueio entre abas de tudo que grava o cookie de refresh: a renovação e as entradas (senha, convite, QR confirmado).
 * O cookie é um só para o navegador inteiro e fica com a ÚLTIMA resposta que chegou. Com um pedido destes por vez, a
 * ordem das respostas é a ordem dos pedidos: quem entra depois sai com o cookie que vale, e as outras abas o seguem
 * (`AuthService` renova ao saber de uma entrada) em vez de continuar com o token de uma conta que o cookie já não tem.
 */
export const SESSION_LOCK = 'uniover-refresh';

/** Executa `run` com o bloqueio; sem `navigator.locks` (navegador antigo), executa direto, como antes. */
export function underSessionLock<T>(
  locks: Pick<LockManager, 'request'> | undefined | null,
  run: () => Promise<T>,
): Promise<T> {
  return locks?.request ? locks.request(SESSION_LOCK, run) : run();
}
