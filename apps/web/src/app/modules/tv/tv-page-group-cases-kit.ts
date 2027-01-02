import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { SessionState } from '../../core/session/session-state';
import { TvAddApi } from './data/tv-add-api';
import { TvApi } from './data/tv-api';
import { TvPrefs } from './data/tv-prefs';
import { TvStore } from './data/tv-store';
import { TvPage } from './tv-page';
import { createFakeTvStore } from './tv-test-kit';

export interface TvPageView {
  fixture: ComponentFixture<TvPage>;
  root: HTMLElement;
}

/** Renders the page as the owner, over a fake store and a fake pairing API. */
export async function mountTvPage() {
  localStorage.clear();
  const store = createFakeTvStore();
  const pairApi = {
    hasPcPairingHistory: vi.fn<TvApi['hasPcPairingHistory']>().mockResolvedValue(false),
    pair: vi.fn<(code?: string) => Promise<void>>().mockResolvedValue(undefined),
    cancelPair: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: TvStore, useValue: store },
      { provide: TvApi, useValue: pairApi },
      // O passo a passo "Conectar nova TV" lê os PCs ao abrir; aqui só importa que ele abre e fecha.
      { provide: TvAddApi, useValue: { pcs: vi.fn().mockResolvedValue([]) } },
    ],
  });
  TestBed.inject(SessionState).setUser({
    id: 'tv-page-user',
    email: 'tv@example.com',
    displayName: 'TV',
  });
  const fixture = TestBed.createComponent(TvPage);
  const root: HTMLElement = fixture.nativeElement;
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return { store, pairApi, fixture, root };
}

export function resetTvPage(): void {
  TestBed.inject(TvPrefs).reset();
  localStorage.clear();
}

/** Reads the view on every call, because some tests create the page again. */
export function tvPageActions(view: () => TvPageView) {
  const render = async () => {
    const { fixture } = view();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const byLabel = (name: string) =>
    view().root.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  const dialogs = () => [...view().root.querySelectorAll<HTMLDialogElement>('app-tv-panel dialog')];
  /** Os três pontos do cabeçalho abrem o menu; o Apps da TV é uma linha dele. */
  const menuButton = () =>
    view().root.querySelector<HTMLButtonElement>('.head button[aria-label="Mais opções"]')!;
  const menuRow = (name: string) =>
    [
      ...view().root.querySelectorAll<HTMLButtonElement>(
        'app-tv-menu button.ui-row, app-tv-menu button.tile',
      ),
    ].find((row) => row.textContent?.includes(name))!;
  /** O caminho de quem usa a tela: abre o menu e toca na linha. O menu sai antes de o painel abrir (um modal por vez). */
  const openApps = async () => {
    menuButton().click();
    await render();
    menuRow('Apps da TV').click();
    await render();
    await render();
  };
  /** O caminho de quem usa a tela: abre o menu e toca numa linha de ação na TV; o menu sai e a ação roda. */
  const chooseOnTv = async (name: string) => {
    menuButton().click();
    await render();
    menuRow(name).click();
    await render();
    await render();
  };
  const customizeSheet = () =>
    view().root.querySelector<HTMLElement>('app-tv-customize-sheet dialog');

  return {
    render,
    byLabel,
    dialogs,
    menuButton,
    menuRow,
    openApps,
    chooseOnTv,
    customizeSheet,
  };
}
