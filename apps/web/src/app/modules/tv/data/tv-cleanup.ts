import { TvCleanupResult } from './tv-types';

/**
 * Abaixo disto o "liberou" é ruído: a memória disponível oscila de um segundo para o outro por conta própria, e dizer
 * "liberou 4 MB" depois de fechar vários apps pareceria erro. O valor mostrado é o relatório do agente, arredondado.
 */
export const CLEANUP_FREED_MIN_MB = 20;

/**
 * Memória liberada para mostrar: arredondada para a dezena ("cerca de 380 MB"), ou `null` se não há o que dizer.
 *
 * O aviso passageiro da limpeza não leva número nenhum (só "TV limpa."): os números ficam na folha da limpeza, onde a
 * pessoa os lê com calma e onde eles não passam voando.
 */
export function freedMegabytes(result: Pick<TvCleanupResult, 'freedMb'>): number | null {
  const freed = result.freedMb;
  if (typeof freed !== 'number' || !Number.isFinite(freed) || freed < CLEANUP_FREED_MIN_MB) {
    return null;
  }
  return Math.round(freed / 10) * 10;
}
