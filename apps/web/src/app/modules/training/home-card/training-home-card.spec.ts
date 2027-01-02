import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { Router } from '@angular/router';
import { SessionRepository } from '../data/sessions/session-repository';
import { TrainingSync } from '../data/sync/training-sync';
import { TrainingAccountDbs } from '../data/training-account-dbs';
import { TEST_ACCOUNT } from '../../../core/offline-queue/queue-test-kit';
import { catalog, eventually, item, saveRoutine, setupScreen } from '../shell/screen-test-kit';
import { TrainingHomeCard } from './training-home-card';

/** The clock of the tests is in a Thursday. */
const [THURSDAY, FRIDAY, MONDAY] = [4, 5, 1];
const LONG = 'A · Peito, ombros e tríceps com ênfase na parte de cima e no alongamento';

describe('TrainingHomeCard', () => {
  let kit: Awaited<ReturnType<typeof setupScreen>>;
  let fixture: ComponentFixture<TrainingHomeCard>;
  let el: HTMLElement;

  beforeEach(async () => {
    localStorage.clear();
    kit = await setupScreen();
    kit.account.signInAs(TEST_ACCOUNT);
  });
  afterEach(() => {
    fixture?.destroy();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  const clean = (node?: Element | null) => node?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const text = (selector: string) => clean(el.querySelector(selector));
  const mount = (current = true) => {
    fixture = TestBed.createComponent(TrainingHomeCard);
    fixture.componentRef.setInput('current', current);
    el = fixture.nativeElement;
    fixture.detectChanges();
  };
  const shows = (selector: string, words: string | null) =>
    eventually(fixture, () => expect(text(selector)).toBe(words));
  const withCatalog = () => kit.trainingDb.exercises.bulkPut(catalog());
  const two = [item('i1', 'supino-reto', 0), item('i2', 'agachamento', 1)];

  async function program(...days: [name: string, weekday: number][]) {
    for (const [name, weekday] of days) {
      const routine = await saveRoutine(name, two);
      await kit.trainingDb.routines.update(routine.id, { programId: 'p', weekdays: [weekday] });
    }
    await kit.trainingDb.program.put({
      id: 'active',
      programId: 'p',
      updatedAt: 0,
      clientUpdatedAt: 0,
    } as never);
  }
  const workout = (fields: object) =>
    kit.trainingDb.sessions.put({
      id: 's1',
      routineId: null,
      startedAt: kit.runtime.now() - 3_600_000,
      finishedAt: null,
      note: '',
      feeling: null,
      deviceId: 'outro-aparelho',
      updatedAt: 0,
      clientUpdatedAt: 0,
      deletedAt: null,
      ...fields,
    });

  it('waits without words, and asks nothing of the server', async () => {
    await withCatalog();
    const start = vi.spyOn(TrainingSync.prototype, 'start');
    const pulls = kit.pull.calls.length;
    mount();
    expect(el.querySelector('.ui-skeleton')).not.toBeNull();
    expect(el.querySelector('button')).toBeNull();
    await shows('.title', 'Sem Rotinas Ainda');
    expect(start).not.toHaveBeenCalled();
    expect(kit.pull.calls.length).toBe(pulls);
  });

  it('opens nothing before its card is the one in front, and reads again when it comes back', async () => {
    await withCatalog();
    mount(false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    fixture.detectChanges();
    expect(el.querySelector('app-training-day-card')).toBeNull();
    fixture.componentRef.setInput('current', true);
    await shows('.title', 'Sem Rotinas Ainda');
    fixture.componentRef.setInput('current', false);
    fixture.detectChanges();
    const read = vi.spyOn(SessionRepository.prototype, 'sessionsBetween');
    window.dispatchEvent(new Event('pageshow'));
    expect(read).not.toHaveBeenCalled();
    expect(text('.title')).toBe('Sem Rotinas Ainda');
    fixture.componentRef.setInput('current', true);
    await eventually(fixture, () => expect(read).toHaveBeenCalled());
  });

  const bring = (current: boolean) => {
    fixture.componentRef.setInput('current', current);
    fixture.detectChanges();
  };
  const pause = async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    fixture.detectChanges();
  };
  const dayCard = () => el.querySelector('app-training-day-card');

  it('does not mount the data of a database that gets ready after another card came', async () => {
    const dbs = TestBed.inject(TrainingAccountDbs);
    let adopted!: () => void;
    vi.spyOn(dbs, 'ensure').mockReturnValueOnce({
      accountId: TEST_ACCOUNT,
      db: kit.trainingDb,
      isReady: () => false,
      ready: new Promise<void>((resolve) => (adopted = resolve)),
    } as never);
    mount();
    bring(false);
    adopted();
    await pause();
    expect(dayCard()).toBeNull();
  });

  it('does not mount it again off screen when the account goes and comes back', async () => {
    await withCatalog();
    mount();
    await shows('.title', 'Sem Rotinas Ainda');
    bring(false);
    kit.account.signInAs('another-account');
    await pause();
    kit.account.signInAs(TEST_ACCOUNT);
    await pause();
    expect(dayCard()).toBeNull();
  });

  it.each([
    ['comes back to the front', () => (bring(false), bring(true))],
    ['is shown again with the app', () => window.dispatchEvent(new Event('pageshow'))],
  ])('reads the open workout again when the card %s', async (_, back) => {
    await withCatalog();
    await program(['A', THURSDAY]);
    mount();
    await shows('button', 'Começar');
    // Written from outside this page: nothing here tells the card.
    await workout({});
    back();
    await shows('.title', 'Treino Aberto em Outro Aparelho');
  });

  it.each([
    ['another card comes', () => bring(false)],
    ['the card is destroyed', () => fixture.destroy()],
  ])('does not open the workout when %s while it starts', async (_, leave) => {
    await withCatalog();
    await program(['A', THURSDAY]);
    const go = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    mount();
    await shows('button', 'Começar');
    el.querySelector('button')!.click();
    leave();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(go).not.toHaveBeenCalled();
  });

  it('does not say that a device that never read the account has no workouts', async () => {
    mount();
    await shows('.title', 'Abra o Treino uma Vez');
  });

  it('shows the workout of today, and starts it in one touch', async () => {
    await withCatalog();
    await program([LONG, THURSDAY], ['B', FRIDAY]);
    const go = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    mount();
    await shows('.name', LONG);
    expect(text('.eyebrow')).toBe('Treino de Hoje');
    expect(text('.meta')).toBe('2 exercícios · Nenhum treino na semana');
    expect(text('button')).toBe('Começar');
    el.querySelector('button')!.click();
    el.querySelector('button')!.click();
    await eventually(fixture, () => expect(go).toHaveBeenCalledWith('/treino/sessao'));
    expect(go).toHaveBeenCalledTimes(1);
    expect(await kit.trainingDb.sessions.count()).toBe(1);
  });

  it('leaves the choice of a program to the module, without starting', async () => {
    await withCatalog();
    await saveRoutine('Livre', two);
    const go = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    mount();
    await shows('button', 'Começar');
    el.querySelector('button')!.click();
    await eventually(fixture, () => expect(go).toHaveBeenCalledWith('/treino'));
    expect(await kit.trainingDb.sessions.count()).toBe(0);
  });

  it('goes straight back into an open workout', async () => {
    await withCatalog();
    await program(['A', THURSDAY]);
    const go = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    mount();
    await shows('button', 'Começar');
    el.querySelector('button')!.click();
    await shows('button', 'Continuar');
    expect(text('.eyebrow')).toBe('Treino em Andamento');
    expect(text('.meta')).toContain('0 de 6 séries');
    go.mockClear();
    el.querySelector('button')!.click();
    expect(go).toHaveBeenCalledWith('/treino/sessao');
  });

  it('says the next one on a day of rest, without a button', async () => {
    await withCatalog();
    await program(['Pernas', MONDAY]);
    mount();
    await shows('.eyebrow', 'Dia de Descanso');
    expect(text('.name')).toBe('Pernas');
    expect(text('.meta')).toBe('Próximo: segunda-feira · Nenhum treino na semana');
    expect(el.querySelector('button')).toBeNull();
  });

  it('says that today is done, and the next one', async () => {
    await withCatalog();
    await program(['A', THURSDAY], ['B', FRIDAY]);
    await workout({ finishedAt: kit.runtime.now() - 60_000 });
    mount();
    await shows('.eyebrow', 'Treino de Hoje Feito');
    expect(text('.name')).toBe('B');
    expect(text('.meta')).toContain('Próximo: amanhã');
    expect(el.querySelector('button')).toBeNull();
  });

  it('does not offer to start what is open on another device', async () => {
    await withCatalog();
    await program(['A', THURSDAY]);
    await workout({});
    mount();
    await shows('.title', 'Treino Aberto em Outro Aparelho');
    expect(el.querySelector('button')).toBeNull();
  });

  it('has no button while the exercises are not on the device', async () => {
    await program(['A', THURSDAY]);
    mount();
    await shows('.name', 'A');
    expect(el.querySelector('button')).toBeNull();
  });
});
