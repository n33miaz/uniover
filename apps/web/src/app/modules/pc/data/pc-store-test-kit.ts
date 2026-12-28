import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { PcAvailability, type PcStatus } from '../../../core/modules/pc-availability';
import { SessionState } from '../../../core/session/session-state';
import { status } from '../pc-test-kit';
import { PcApi } from './pc-api';
import { PcStore } from './pc-store';

export function setup(initial: PcStatus | null = status()) {
  const current = signal<PcStatus | null>(initial);
  const availability = {
    status: current.asReadonly(),
    apps: () => current()?.apps ?? [],
    capabilities: () => current()?.capabilities ?? [],
    volume: () => current()?.volume ?? null,
    inUse: () => null,
    refresh: vi.fn(() => Promise.resolve(true)),
  };
  const api = {
    pointer: vi.fn(() => Promise.resolve()),
    click: vi.fn(() => Promise.resolve()),
    key: vi.fn(() => Promise.resolve()),
    keyRelease: vi.fn<(key: string, options?: unknown) => Promise<void>>(() => Promise.resolve()),
    text: vi.fn(() => Promise.resolve()),
    edit: vi.fn(() => Promise.resolve()),
    media: vi.fn(() => Promise.resolve()),
    power: vi.fn<(...args: unknown[]) => Promise<string | null>>(() => Promise.resolve(null)),
    launch: vi.fn(() => Promise.resolve()),
    zoom: vi.fn<(steps: number) => Promise<void>>(() => Promise.resolve()),
    volume: vi.fn<(change: { level?: number; muted?: boolean }) => Promise<void>>(() =>
      Promise.resolve(),
    ),
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: PcAvailability, useValue: availability },
      { provide: PcApi, useValue: api },
    ],
  });
  return { store: TestBed.inject(PcStore), api, availability, current };
}

export function signIn(id: string) {
  TestBed.inject(SessionState).setUser({
    id,
    email: `${id}@exemplo.com`,
    displayName: id,
    role: 'owner',
  });
}
