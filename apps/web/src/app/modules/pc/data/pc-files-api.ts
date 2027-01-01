import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { components } from '../../../core/api/generated/schema';
import { PcHttp } from '../../../core/direct/pc-http';
import { OPERATION_HEADER, newOperationId } from './pc-operation';

type Schemas = components['schemas'];
export type PcFilesRoots = Schemas['PcFilesRoots'];
export type PcFilesPage = Schemas['PcFilesPage'];
export type PcFilesItem = Schemas['PcFilesItem'];
export type PcFilesAccessAnswer = Schemas['PcFilesAccess'];
export type PcFilesRoot = Schemas['PcFilesRoot'];
export type PcFilesChange = Schemas['PcFilesChangeRequest'];

/** A folder of the PC: a root it published and the names below it, never a path of the system. */
export interface PcFilesFolder {
  readonly root: string;
  readonly path: readonly string[];
}

/** The folder of the received files (`Downloads\uniover` on the PC). */
export const PC_INBOX: PcFilesFolder = { root: 'inbox', path: [] };

/** The page of the files. The folder on show is never part of the address. */
export const FILES_PAGE = '/pc/arquivos';

export function sameFolder(one: PcFilesFolder, other: PcFilesFolder): boolean {
  return (
    one.root === other.root &&
    one.path.length === other.path.length &&
    one.path.every((name, index) => name === other.path[index])
  );
}

export interface PcFilesPut {
  readonly transferId: string;
  readonly folder: PcFilesFolder;
  readonly name: string;
  readonly size: number;
}

export interface PcFilesGet {
  readonly transferId: string;
  readonly folder: PcFilesFolder;
  readonly name: string;
  /** What is already here and checked. */
  readonly offset: number;
}

/**
 * The control of the files of the PC. Only questions and beginnings go through here: the bytes go through the direct
 * channel. The first call asks for the passkey and opens the session of files; a later one opens it again when it ended.
 * The names always go in the body, never in the address.
 */
@Injectable({ providedIn: 'root' })
export class PcFilesApi {
  private readonly http = inject(PcHttp);

  roots(): Promise<PcFilesRoots> {
    return firstValueFrom(this.http.get<PcFilesRoots>('files/roots', { headers: operation() }));
  }

  /** One page; `cursor` is the one of the page before. */
  list(
    folder: PcFilesFolder,
    order: 'name' | 'recent',
    cursor: string | null = null,
  ): Promise<PcFilesPage> {
    return this.post('list', { folder, order, ...(cursor !== null ? { cursor } : {}) });
  }

  async change(change: PcFilesChange): Promise<void> {
    await this.post('change', change);
  }

  /** Begins or, with the same `transferId`, resumes; answers how much the PC already has. */
  async put(request: PcFilesPut): Promise<{ readonly offset: number }> {
    const ready = await this.post<Schemas['PcFilesPutReady']>('put', request);
    return { offset: Number(ready.offset) };
  }

  /** Begins or resumes; answers the size now and where the PC sends from (0 when the file changed). */
  async get(request: PcFilesGet): Promise<{ readonly offset: number; readonly size: number }> {
    const ready = await this.post<Schemas['PcFilesGetReady']>('get', request);
    return { offset: Number(ready.offset), size: Number(ready.size) };
  }

  /**
   * Tells `pc` that the phone has the whole file: the same beginning with nothing missing. A PC that no longer knows the
   * transfer would send it again from the start, so that one is called off.
   */
  async confirm(file: Omit<PcFilesGet, 'offset'>, size: number, pc: string | null): Promise<void> {
    const ready = await this.post<Schemas['PcFilesGetReady']>('get', { ...file, offset: size }, pc);
    if (Number(ready.offset) !== size) await this.cancel(file.transferId, pc);
  }

  /** `pc` names the PC of the transfer: the person may have moved to another one. */
  async cancel(targetId: string, pc: string | null): Promise<void> {
    await this.post('cancel', { targetId }, pc);
  }

  /** Whether the files are on at the PC; asks for no passkey, and works with them off. */
  access(): Promise<PcFilesAccessAnswer> {
    return firstValueFrom(
      this.http.get<PcFilesAccessAnswer>('files/access', { headers: operation() }),
    );
  }

  /** Turns the files off at `pc`, the one the person confirmed. Nothing here turns them on. */
  accessOff(pc: string | null): Promise<PcFilesAccessAnswer> {
    return this.post('access/off', null, pc);
  }

  private post<T>(path: string, body: unknown, pc: string | null = null): Promise<T> {
    return firstValueFrom(
      this.http.post<T>(`files/${path}`, body, {
        headers: operation(),
        ...(pc !== null ? { pc } : {}),
      }),
    );
  }
}

function operation(): Record<string, string> {
  return { [OPERATION_HEADER]: newOperationId() };
}
