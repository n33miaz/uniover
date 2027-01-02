import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, vi } from 'vitest';
import { TvPeople, TvPerson } from '../../core/tv-people/tv-people';
import { TvPermissionService } from '../../core/tv-permission/tv-permission.service';
import { SystemApi, TvComputer, TvItem } from './system-api';
import { TvEditSheet } from './tv-edit-sheet';

export const FREE: TvComputer = {
  slug: 'pc-livre',
  name: 'Notebook',
  platform: 'linux',
  online: true,
};
export const OWN: TvComputer = {
  slug: 'pc-amigo',
  name: 'PC do Raphael',
  platform: 'windows',
  online: true,
};

export const TV: TvItem = {
  id: 'tv-2',
  name: 'Raphael',
  isDefault: false,
  agentSlug: 'pc-amigo',
  kind: 'samsung',
  online: true,
  capabilities: ['tv.remote', 'tv.kind.samsung'],
  allowBackgroundAppClosing: false,
};
export const DEFAULT_TV: TvItem = {
  ...TV,
  id: 'tv-1',
  name: 'Sala',
  isDefault: true,
  kind: 'android',
};

const person = (id: string, name: string, uses = false): TvPerson => ({
  id,
  name,
  uses,
  paused: false,
  opensTv: true,
});

export function setupTvEditSheet() {
  const api = {
    createTv: vi.fn(),
    updateTv: vi.fn(),
    mergeTv: vi.fn(),
    deleteTv: vi.fn(),
    tvCleanupReports: vi.fn(),
    tvApps: vi.fn(),
    tvFocusCatalog: vi.fn(),
    nearbyTvs: vi.fn(),
    tvs: vi.fn(),
  };
  const permission = {
    ask: vi.fn(),
    waitForGrant: vi.fn(),
    acceptReader: vi.fn(),
    follow: <T>(work: () => Promise<T>) => work(),
    accepted: signal<string | null>(null),
  };
  const tvPeople = { people: vi.fn(), change: vi.fn() };

  beforeEach(() => {
    api.createTv.mockReset().mockImplementation(async (agentSlug: string, name: string) => ({
      ...TV,
      id: 'tv-novo',
      name,
      agentSlug,
    }));
    api.updateTv.mockReset().mockImplementation(async (id: string, change: Partial<TvItem>) => ({
      ...TV,
      id,
      ...change,
    }));
    api.mergeTv.mockReset().mockResolvedValue(DEFAULT_TV);
    api.deleteTv.mockReset().mockResolvedValue(undefined);
    api.tvCleanupReports.mockReset().mockResolvedValue([]);
    api.tvApps.mockReset().mockResolvedValue([]);
    api.tvFocusCatalog.mockReset().mockRejectedValue(new Error('sem catálogo neste teste'));
    api.nearbyTvs.mockReset().mockResolvedValue({ status: 'ok', items: [] });
    api.tvs.mockReset().mockResolvedValue([]);
    permission.ask.mockReset().mockResolvedValue('asked');
    permission.waitForGrant.mockReset().mockResolvedValue(true);
    permission.acceptReader.mockReset().mockReturnValue(() => Promise.resolve(true));
    tvPeople.people
      .mockReset()
      .mockImplementation(async (tvId: string | null) => [
        person('g1', 'Bia', tvId !== null),
        person('g2', 'Caio'),
      ]);
    tvPeople.change.mockReset().mockResolvedValue([]);
    TestBed.configureTestingModule({
      providers: [
        { provide: SystemApi, useValue: api },
        provideRouter([]),
        { provide: TvPeople, useValue: tvPeople },
        { provide: TvPermissionService, useValue: permission },
      ],
    });
  });

  async function render(tv: TvItem | null, computers: TvComputer[]) {
    const fixture = TestBed.createComponent(TvEditSheet);
    fixture.componentRef.setInput('tv', tv);
    fixture.componentRef.setInput('computers', computers);
    const closed: (boolean | 'joined')[] = [];
    fixture.componentInstance.closed.subscribe((changed) => closed.push(changed));
    const settle = async () => {
      await fixture.whenStable();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    fixture.detectChanges();
    await settle();
    const el = fixture.nativeElement as HTMLElement;
    const name = () => el.querySelector<HTMLInputElement>('#tv-edit-name')!;
    const type = async (text: string) => {
      name().value = text;
      name().dispatchEvent(new Event('input'));
      await settle();
    };
    const radio = (computerName: string) =>
      Array.from(el.querySelectorAll<HTMLElement>('label.choice'))
        .find((row) => row.querySelector('.ui-row-title')?.textContent?.trim() === computerName)!
        .querySelector<HTMLInputElement>('input')!;
    const pick = async (computerName: string) => {
      radio(computerName).click();
      await settle();
    };
    const person = (personName: string) =>
      Array.from(el.querySelectorAll<HTMLElement>('app-tv-people-rows label'))
        .find((row) => row.querySelector('.ui-row-title')?.textContent?.trim() === personName)!
        .querySelector<HTMLInputElement>('input')!;
    const flip = async (personName: string) => {
      person(personName).click();
      await settle();
    };
    const button = (text: string) =>
      Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find(
        (b) => b.textContent?.trim() === text,
      )!;
    const save = async () => {
      el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await settle();
    };
    const error = () => el.querySelector('.error')?.textContent?.replace(/\s+/g, ' ').trim();
    return {
      fixture,
      el,
      name,
      type,
      radio,
      pick,
      person,
      flip,
      button,
      save,
      error,
      settle,
      closed,
    };
  }

  return { api, permission, tvPeople, render };
}
