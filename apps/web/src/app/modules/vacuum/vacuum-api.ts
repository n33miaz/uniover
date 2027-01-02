import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { type Observable, firstValueFrom, timeout } from 'rxjs';
import { isPermissionDenied, problemOf } from '../../core/auth/api-problem';
import type { components } from '../../core/api/generated/schema';
import { APP_CONFIG } from '../../core/config/app-config';
import type { UniOverVacuumControl } from '../../core/native/native-plugins';
import type { VacuumCommand } from './vacuum-types';

export type VacuumRobot = components['schemas']['VacuumRobotResponse'];
/** A delivery that one PC opened: it shows the code of this public key. */
export type VacuumOffer = components['schemas']['VacuumDeliveryResponse'];
type OwnPc = components['schemas']['OwnAgentSummary'];

type Controls = readonly UniOverVacuumControl[];

const BASE = `${APP_CONFIG.apiBase}/v1/vacuum/robots`;
const LIST_MS = 10_000;
/** Above the 20 seconds that the API waits for the PC. */
const PC_MS = 30_000;
/** The key may wait for another request to the same PC before its own 20 seconds. */
const KEY_MS = 45_000;

const FAMILY = `${APP_CONFIG.apiBase}/v1/identity/household`;

const rejection = (code: string) => Object.assign(new Error(code), { code });

/** The API itself, and not a PC, says that the account does not reach what it asked for. */
function isOutOfReach(error: unknown): boolean {
  const problem = problemOf(error);
  return !!problem && ((problem.status === 404 && !problem.code) || isPermissionDenied(problem));
}

/** What a rejection of `VacuumApi` says of that. */
export const outOfReach = (error: unknown) =>
  (error as { outOfReach?: boolean } | null)?.outOfReach === true;

/** The code of a refusal: the one of the API, or what its status means. `null`: no answer that says anything. */
function refusalCode(error: unknown): string | null {
  const problem = problemOf(error);
  if (!problem || problem.isNetwork) return null;
  if (problem.code) return problem.code;
  if (problem.status === 404) return 'unknown_robot';
  if (problem.status === 403) return 'forbidden';
  if (problem.status === 429) return 'rate_limited';
  // Without a code: the account has as many robots as it may.
  if (problem.status === 409) return 'full';
  return problem.status >= 500 ? null : 'invalid';
}

/** The robots of the account, read and commanded by one of its PCs. Every method asks once and rejects with a `code`. */
@Injectable({ providedIn: 'root' })
export class VacuumApi {
  private readonly http = inject(HttpClient);

  async robots(): Promise<readonly VacuumRobot[]> {
    const { robots } = await this.ask(
      this.http.get<components['schemas']['VacuumRobotsResponse']>(BASE),
      LIST_MS,
      'no_server',
    );
    return robots;
  }

  /** The name of who shares each received robot, by the account: the robots tell only its id. */
  async holders(): Promise<Readonly<Record<string, string>>> {
    const { others } = await this.ask(
      this.http.get<components['schemas']['HouseholdsResponse']>(FAMILY),
      LIST_MS,
      'no_server',
    );
    const holders = others.flatMap(({ members }) => members.filter(({ isOwner }) => isOwner));
    return Object.fromEntries(holders.map(({ userId, displayName }) => [userId, displayName]));
  }

  async state(id: string): Promise<Controls> {
    const { controls } = await this.ask(
      this.http.get<{ readonly controls: Controls }>(`${this.url(id)}/state`),
      PC_MS,
      'no_server',
    );
    return controls;
  }

  /** Never repeated: without an answer that says so, the robot may have received it. */
  async command(id: string, command: VacuumCommand): Promise<Controls> {
    const { controls } = await this.ask(
      this.http.post<{ readonly controls?: Controls }>(`${this.url(id)}/commands`, command),
      PC_MS,
      'uncertain',
    );
    if (!controls) throw rejection('uncertain');
    return controls;
  }

  /** The PCs that the account paired; `forbidden` without the PC control. */
  pcs(): Promise<readonly OwnPc[]> {
    return this.ask(
      this.http.get<OwnPc[]>(`${APP_CONFIG.apiBase}/v1/devices/agents/own`),
      LIST_MS,
      'no_server',
    );
  }

  /** Puts a robot of this phone in the account; the known one when the hash repeats. */
  add(name: string, hash: string): Promise<VacuumRobot> {
    const body: components['schemas']['VacuumRobotRequest'] = { name, hash };
    return this.ask(this.http.post<VacuumRobot>(BASE, body), LIST_MS, 'no_server');
  }

  /** The PC shows a code and waits for the key for 5 minutes. */
  beginKey(id: string, agentId: string): Promise<VacuumOffer> {
    const body: components['schemas']['VacuumCarrierRequest'] = { agentId };
    return this.ask(
      this.http.post<VacuumOffer>(`${this.url(id)}/carriers`, body),
      PC_MS,
      'no_server',
    );
  }

  /** Never repeated: without an answer that says so, the PC may have the key. */
  async putKey(id: string, agentId: string, transferId: string, sealed: string): Promise<void> {
    const body: components['schemas']['VacuumKeyRequest'] = { transferId, sealed };
    await this.ask(
      this.http.put<void>(`${this.carrier(id, agentId)}/key`, body),
      KEY_MS,
      'uncertain',
    );
  }

  /** The PC erases the key when it hears of it, now or when it is on again. */
  async takeKey(id: string, agentId: string): Promise<void> {
    await this.ask(this.http.delete<void>(this.carrier(id, agentId)), LIST_MS, 'no_server');
  }

  private carrier(id: string, agentId: string): string {
    return `${this.url(id)}/carriers/${encodeURIComponent(agentId)}`;
  }

  private url(id: string): string {
    return `${BASE}/${encodeURIComponent(id)}`;
  }

  /** `silent`: the code of an answer that did not come. */
  private async ask<T>(request: Observable<T>, ms: number, silent: string): Promise<T> {
    try {
      return await firstValueFrom(request.pipe(timeout(ms)));
    } catch (error) {
      throw Object.assign(rejection(refusalCode(error) ?? silent), {
        outOfReach: isOutOfReach(error),
      });
    }
  }
}
