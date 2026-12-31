import type { components } from '../api/generated/schema';
import type { PcStatus } from '../modules/pc-availability';
import type { DeviceCount, HomeStatus } from './home-status.port';

type ListedTvDto = components['schemas']['TvSummary'];

/** Whether a device answers; `null` when nobody can tell it from here. */
export type Answer = boolean | null;

export interface TvAnswer {
  readonly id: string;
  readonly answers: Answer;
}

/** A TV this phone is connected to by itself; `tvId` is `null` when only this phone has it. */
export interface PhoneTvAnswer {
  readonly tvId: string | null;
  readonly answers: Answer;
}

export interface DeviceReadings {
  /** `null`: not read yet. An account that may not use them has none. */
  readonly pcs: readonly boolean[] | null;
  readonly tvs: readonly TvAnswer[] | null;
  readonly phone: readonly PhoneTvAnswer[];
}

export type DeviceReach = Pick<HomeStatus, 'agent' | 'agentLinked' | 'pcs' | 'tvs'>;

/** The links of a TV that its PC cannot use now. A TV that is off or asleep still answers to its PC. */
const SILENT_LINKS: readonly unknown[] = ['pc_offline', 'tv_unresponsive'];

function answerOf(tv: Partial<ListedTvDto>): Answer {
  // With no PC behind it, the server never knows: only a phone does.
  if (tv.appOnly === true || typeof tv.online !== 'boolean') return null;
  return tv.online && !SILENT_LINKS.includes(tv.link?.state);
}

/** The TVs of `GET /v1/tv/tvs`; `null` for a body that is not a list. */
export function tvAnswers(body: unknown): readonly TvAnswer[] | null {
  const items = (body as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return null;
  return items.flatMap((item: Partial<ListedTvDto> | null) =>
    typeof item?.id === 'string' ? [{ id: item.id, answers: answerOf(item) }] : [],
  );
}

/** The PCs the account may use, its own and the shared ones; those nearby of other people are never here. */
export function pcAnswers(status: PcStatus | null): readonly boolean[] | null {
  if (!status) return null;
  if (status.pcs?.length) return status.pcs.map((pc) => pc.online);
  return status.available ? [status.online] : [];
}

const count = (answers: readonly Answer[]): DeviceCount => ({
  online: answers.filter((answer) => answer === true).length,
  total: answers.length,
});

/** One TV may be told by its PC and by the phone: it counts once, and either of them is enough. */
function mergeTvs({ tvs, phone }: DeviceReadings): readonly Answer[] {
  const known = new Map((tvs ?? []).map((tv) => [tv.id, tv.answers]));
  const onlyHere: Answer[] = [];
  for (const { tvId, answers } of phone) {
    if (tvId === null) onlyHere.push(answers);
    else if (tvs === null || known.has(tvId)) {
      known.set(tvId, answers === true ? true : (known.get(tvId) ?? answers));
    }
  }
  return [...known.values(), ...onlyHere];
}

/** The state of everything the account can use, in one answer. */
export function reachOf(readings: DeviceReadings): DeviceReach {
  const tvs = mergeTvs(readings);
  const all = [...(readings.pcs ?? []), ...tvs];
  const counts = { pcs: count(readings.pcs ?? []), tvs: count(tvs) };
  if (all.includes(true)) return { agent: 'online', agentLinked: true, ...counts };
  if (readings.pcs === null || readings.tvs === null)
    return { agent: 'unknown', agentLinked: null };
  if (all.length === 0) return { agent: 'unknown', agentLinked: false };
  return { agent: all.includes(false) ? 'offline' : 'unknown', agentLinked: true, ...counts };
}
