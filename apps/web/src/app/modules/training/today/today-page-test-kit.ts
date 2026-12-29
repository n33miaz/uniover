import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { expect } from 'vitest';
import { setupSessions } from '../data/sessions/session-data-test-kit';
import { TrainingSync } from '../data/sync/training-sync';
import { catalog } from '../shell/screen-test-kit';
import { TrainingHeaderActions } from '../shell/training-header-actions';
import { TodayPage } from './today.page';
import { WorkoutDay } from './workout-day';
import { WorkoutExercise } from './workout-exercise';

export async function open(url = '/treino') {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([
        { path: 'treino', component: TodayPage },
        { path: 'treino/sessao', component: WorkoutDay },
        { path: 'treino/sessao/exercicio', component: WorkoutExercise },
      ]),
    ],
  });
  const t = setupSessions();
  await TestBed.inject(TrainingSync).start();
  await t.trainingDb.exercises.bulkPut(catalog());
  localStorage.clear();
  const harness = await RouterTestingHarness.create();
  return { ...t, harness, url };
}

export type Kit = Awaited<ReturnType<typeof open>>;

export async function show(kit: Kit) {
  await kit.harness.navigateByUrl(kit.url, TodayPage);
  const el = kit.harness.routeNativeElement as HTMLElement;
  return { el, fixture: kit.harness.fixture };
}

/** O menu mora no topo compartilhado da casca: a tela só registra a ação, e aqui se faz o que o botão do topo faz. */
export const openHeaderMenu = (id: string) => {
  const action = TestBed.inject(TrainingHeaderActions)
    .actions()
    .find((item) => item.id === id);
  expect(action?.label).toBe('Opções do treino');
  action!.run();
};
export const text = (el: Element) => el.textContent?.replace(/\s+/g, ' ') ?? '';
export const buttons = (el: ParentNode) =>
  Array.from(el.querySelectorAll<HTMLButtonElement>('button'));
export const button = (el: ParentNode, label: string) =>
  buttons(el).find((node) => node.textContent?.replace(/\s+/g, ' ').includes(label))!;
