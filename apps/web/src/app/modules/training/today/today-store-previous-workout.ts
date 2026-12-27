import type { LocalSession } from '../data/sessions/session';
import type { SessionRepository } from '../data/sessions/session-repository';
import {
  addDays,
  civilDateOf,
  dateKey,
  dateKeyOf,
  deviceTimeZone,
  startOfDay,
} from '../domain/progress/calendar';

/** O treino encerrado mais recente antes de hoje, para o atalho "Treino de Ontem" de Hoje. */
export interface PreviousWorkout {
  readonly sessionId: string;
  /** O dia em que começou (`AAAA-MM-DD`, no fuso do aparelho). */
  readonly dayKey: string;
  /** Foi ontem: o atalho diz "Treino de Ontem"; sendo mais antigo, diz "Último Treino" com a data. */
  readonly yesterday: boolean;
}

/**
 * O treino encerrado mais recente que começou antes de hoje e tem ao menos uma série de trabalho (o mesmo critério do
 * calendário: sem série não há resumo para abrir). O dia é o do fuso do aparelho, nunca o de UTC. Percorre do mais novo
 * ao mais antigo até achar um válido, por mais sessões vazias que haja no caminho. É um atalho: se o banco falhar ao
 * ler as séries, ele some (`null`), sem derrubar a leitura das rotinas, da ficha do dia e do resumo da semana.
 */
export async function findPreviousWorkout(
  repository: Pick<SessionRepository, 'setsOfSession'>,
  sessions: readonly LocalSession[],
  now: number,
): Promise<PreviousWorkout | null> {
  const zone = deviceTimeZone();
  const today = civilDateOf(now, zone);
  const todayStart = startOfDay(today, zone);
  const yesterdayKey = dateKeyOf(addDays(today, -1));
  const earlier = sessions
    .filter(
      (session) =>
        session.finishedAt !== null && session.deletedAt === null && session.startedAt < todayStart,
    )
    .sort((a, b) => b.startedAt - a.startedAt);
  for (const session of earlier) {
    try {
      const sets = await repository.setsOfSession(session.id);
      if (sets.some((set) => set.setType !== 'warmup')) {
        const dayKey = dateKey(session.startedAt, zone);
        return { sessionId: session.id, dayKey, yesterday: dayKey === yesterdayKey };
      }
    } catch {
      // Banco local sem resposta: sem atalho, e a tela de Hoje segue de pé com o resto.
      return null;
    }
  }
  return null;
}
