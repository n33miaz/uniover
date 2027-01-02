import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { type Observable, firstValueFrom, timeout } from 'rxjs';
import { problemOf } from '../../core/auth/api-problem';
import type { components } from '../../core/api/generated/schema';
import { APP_CONFIG } from '../../core/config/app-config';
import type { UniOverVacuumControl } from '../../core/native/native-plugins';
import type { VacuumCommand } from './vacuum-types';

export type VacuumRobot = components['schemas']['VacuumRobotResponse'];

type Controls = readonly UniOverVacuumControl[];

const BASE = `${APP_CONFIG.apiBase}/v1/vacuum/robots`;
const LIST_MS = 10_000;
/** Above the 20 seconds that the API waits for the PC. */
const PC_MS = 30_000;

const rejection = (code: string) => Object.assign(new Error(code), { code });

/** The code of a refusal: the one of the API, or what its status means. `null`: no answer that says anything. */
function refusalCode(error: unknown): string | null {
  const problem = problemOf(error);
  if (!problem || problem.isNetwork) return null;
  if (problem.code) return problem.code;
  if (problem.status === 404) return 'unknown_robot';
  if (problem.status === 403) return 'forbidden';
  if (problem.status === 429) return 'rate_limited';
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

  private url(id: string): string {
    return `${BASE}/${encodeURIComponent(id)}`;
  }

  /** `silent`: the code of an answer that did not come. */
  private async ask<T>(request: Observable<T>, ms: number, silent: string): Promise<T> {
    try {
      return await firstValueFrom(request.pipe(timeout(ms)));
    } catch (error) {
      throw rejection(refusalCode(error) ?? silent);
    }
  }
}
