import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcAvailability, type PcStatus } from '../../../core/modules/pc-availability';
import { status } from '../pc-test-kit';
import { PcApi } from './pc-api';
import { pcFailureOf } from './pc-failure';
import { OPERATION_HEADER } from './pc-operation';
import { PcStore } from './pc-store';
import type { PcLidChange, PcLidState } from './pc-types';

const NOW: PcLidState = { ac: 'shutdown', dc: 'sleep' };

describe('PcApi closed lid', () => {
  const open = () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    return { api: TestBed.inject(PcApi), http: TestBed.inject(HttpTestingController) };
  };

  it('reads with a plain GET', async () => {
    const { api, http } = open();
    const reading = api.lid();
    const sent = http.expectOne((req) => req.url.endsWith('/v1/pc/power/lid'));
    expect(sent.request.method).toBe('GET');
    sent.flush({ ...NOW, at: '2026-11-14T12:00:00Z' });
    expect(await reading).toEqual(NOW);
  });

  it('changes only the chosen side, with the operation, and returns what became valid', async () => {
    const { api, http } = open();
    const changing = api.lid({ dc: 'nothing' });
    const sent = http.expectOne((req) => req.url.endsWith('/v1/pc/power/lid'));
    expect(sent.request.method).toBe('POST');
    expect(sent.request.body).toEqual({ dc: 'nothing' });
    expect(sent.request.headers.has(OPERATION_HEADER)).toBe(true);
    sent.flush({ ...NOW, at: '2026-11-14T12:00:00Z' });
    expect(await changing).toEqual(NOW);
  });
});

describe('PcStore closed lid', () => {
  const open = (overrides: Partial<PcStatus>) => {
    const current = signal<PcStatus | null>(status(overrides));
    const api = {
      lid: vi.fn<(change?: PcLidChange) => Promise<PcLidState>>(() => Promise.resolve(NOW)),
    };
    TestBed.configureTestingModule({
      providers: [
        {
          provide: PcAvailability,
          useValue: {
            status: current.asReadonly(),
            apps: () => [],
            capabilities: () => current()?.capabilities ?? [],
            volume: () => null,
            refresh: () => Promise.resolve(true),
          },
        },
        { provide: PcApi, useValue: api },
      ],
    });
    return { store: TestBed.inject(PcStore), api };
  };

  it('knows the lid only when the agent declares it', () => {
    expect(open({}).store.supportsLid()).toBe(false);
    TestBed.resetTestingModule();
    expect(open({ capabilities: ['pc.power.lid.v1'] }).store.supportsLid()).toBe(true);
  });

  it('reads and changes, and returns what the PC said', async () => {
    const { store, api } = open({});
    expect(await store.lid()).toEqual({ ok: true, value: NOW });
    expect(await store.lid({ ac: 'sleep' })).toEqual({ ok: true, value: NOW });
    expect(api.lid.mock.calls).toEqual([[undefined], [{ ac: 'sleep' }]]);
  });

  it('a refusal comes back as a failure, and a PC that is off is not asked', async () => {
    const { store, api } = open({});
    api.lid.mockRejectedValueOnce(new HttpErrorResponse({ status: 504 }));
    expect((await store.lid({ ac: 'sleep' })).ok).toBe(false);
    TestBed.resetTestingModule();
    const off = open({ online: false });
    expect((await off.store.lid()).ok).toBe(false);
    expect(off.api.lid).not.toHaveBeenCalled();
  });

  it('a choice Windows did not take has its own text', () => {
    const refused = new HttpErrorResponse({
      status: 502,
      error: { type: '/problems/agent-command-failed', agentError: 'lid_not_applied' },
    });
    expect(pcFailureOf(refused).message).toBe('O Windows não aceitou esta escolha.');
  });
});
