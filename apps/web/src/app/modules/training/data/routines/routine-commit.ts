import type { OfflineQueue } from '../../../../core/offline-queue/offline-queue';
import { commitAndQueue } from '../sync/unsent-writes';
import type { TrainingDb } from '../training-db';
import { ACTIVE_PROGRAM_ID, type LocalProgram, toProgramBody } from './program';
import { type LocalRoutine, toUpsertBody } from './routine';
import { PROGRAM_PATH, routinePath } from './routine-api';

export interface PendingWrite {
  readonly written: LocalRoutine;
  readonly previous: LocalRoutine | undefined;
  readonly deleted: boolean;
}

/** A escolha do programa que vai junto das fichas, com o que havia antes (para desfazer). */
export interface ProgramWrite {
  readonly written: LocalProgram;
  readonly previous: LocalProgram | undefined;
}

/** Onde a escrita grava, e quem avisar quando a tela precisa reler. */
export interface CommitTarget {
  readonly db: TrainingDb;
  readonly queue: OfflineQueue;
  readonly changed: () => void;
}

/**
 * Grava no banco local e enfileira um `PUT` por rotina (e o do programa, quando a escrita escolhe um). As gravações
 * locais entram numa transação só. `false` = a fila recusou por falta de espaço: o que já tinha entrado na fila é
 * descartado e as gravações locais são desfeitas. (Se o envio já tiver levado uma das primeiras escritas ao
 * servidor, o descarte não a alcança; o próximo puxar traz a rotina de volta, então nada se perde.)
 *
 * `precondition` (opcional) roda DENTRO da transação, antes de gravar: se devolve `false`, nada é gravado nem enfileirado
 * e o resultado é `'refused'`. A transação do IndexedDB não roda junto com outra sobre as mesmas tabelas, nem vinda de
 * outra aba, então a conferência e a gravação são uma coisa só.
 */
export function commitRoutineWrites(
  target: CommitTarget,
  writes: readonly PendingWrite[],
  program?: ProgramWrite,
): Promise<boolean>;
export function commitRoutineWrites(
  target: CommitTarget,
  writes: readonly PendingWrite[],
  program: ProgramWrite | undefined,
  precondition: (() => Promise<boolean>) | undefined,
): Promise<boolean | 'refused'>;
export function commitRoutineWrites(
  { db, queue, changed }: CommitTarget,
  writes: readonly PendingWrite[],
  program?: ProgramWrite,
  precondition?: () => Promise<boolean>,
): Promise<boolean | 'refused'> {
  const requests = writes.map((write) => ({
    url: routinePath(write.written.id),
    body: toUpsertBody(write.written, write.deleted) as unknown,
  }));
  if (program) requests.push({ url: PROGRAM_PATH, body: toProgramBody(program.written) });

  return commitAndQueue<'refused'>(db, queue, {
    // Os treinos entram porque uma `precondition` pode depender deles.
    tables: [db.routines, db.program, db.sessions],
    requests,
    apply: async () => {
      if (precondition && !(await precondition())) return 'refused';
      await db.routines.bulkPut(writes.map((write) => write.written));
      if (program) await db.program.put(program.written);
      return undefined;
    },
    revert: () => undoLocal(db, writes, program),
    changed,
  });
}

/** Desfaz as gravações locais que a fila recusou; só mexe na linha se ela ainda é a que foi gravada. */
async function undoLocal(
  db: TrainingDb,
  writes: readonly PendingWrite[],
  program?: ProgramWrite,
): Promise<void> {
  for (const { written, previous } of writes) {
    const current = await db.routines.get(written.id);
    if (current === undefined || current.clientUpdatedAt !== written.clientUpdatedAt) continue;
    if (previous) await db.routines.put(previous);
    else await db.routines.delete(written.id);
  }
  if (program) {
    const current = await db.program.get(ACTIVE_PROGRAM_ID);
    if (current?.clientUpdatedAt === program.written.clientUpdatedAt) {
      if (program.previous) await db.program.put(program.previous);
      else await db.program.delete(ACTIVE_PROGRAM_ID);
    }
  }
}
