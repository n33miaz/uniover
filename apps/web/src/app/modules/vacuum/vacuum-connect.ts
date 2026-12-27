import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  inject,
  output,
  signal,
  viewChild,
} from '@angular/core';
import type { UniOverVacuumFound, UniOverVacuumRegion } from '../../core/native/native-plugins';
import { registerUnsavedWork } from '../../core/pwa/unsaved-work';
import { TvIcon } from '../../shared/ui/tv-icon';
import { failureText, searchFailureText, vacuumErrorCode } from './vacuum-errors';
import { VacuumIcon } from './vacuum-icon';
import { VacuumOptionsSheet } from './vacuum-options-sheet';
import { VacuumStore, type VacuumAccess } from './vacuum-store';
import { named } from './vacuum-types';

/** How long the app listens, in seconds. */
const SEARCH_S = 20;
const KEY_LENGTH = 16;

type Step = 'search' | 'found' | 'pair' | 'project' | 'access' | 'key';

/** The steps that lead to the project, in the order of the screen. */
const PROJECT_STEPS: readonly Step[] = ['pair', 'project', 'access'];

/** The regions of a project; the first one is the usual one for Brazil. */
const REGIONS: readonly { readonly id: UniOverVacuumRegion; readonly label: string }[] = [
  { id: 'us', label: $localize`:@@vacuum.region.us:América (oeste)` },
  { id: 'us-e', label: $localize`:@@vacuum.region.us-e:América (leste)` },
  { id: 'eu', label: $localize`:@@vacuum.region.eu:Europa (central)` },
  { id: 'eu-w', label: $localize`:@@vacuum.region.eu-w:Europa (ocidental)` },
  { id: 'cn', label: $localize`:@@vacuum.region.cn:China` },
  { id: 'in', label: $localize`:@@vacuum.region.in:Índia` },
  { id: 'sg', label: $localize`:@@vacuum.region.sg:Singapura` },
];

/**
 * From the search to a connected robot, one step at a time. The secret and the key live in their field until they are sent:
 * the field is emptied at each try, and nothing else has them.
 */
@Component({
  selector: 'app-vacuum-connect',
  imports: [TvIcon, VacuumIcon, VacuumOptionsSheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './vacuum-connect.html',
  styleUrl: './vacuum-connect.css',
})
export class VacuumConnect implements OnInit {
  /** The person left without connecting. */
  readonly left = output<void>();
  /** The id of the robot, connected now or before. */
  readonly connected = output<string>();

  protected readonly store = inject(VacuumStore);
  private readonly injector = inject(Injector);
  private readonly title = viewChild<ElementRef<HTMLElement>>('title');
  private readonly alert = viewChild<ElementRef<HTMLElement>>('alert');
  private gone = false;

  protected readonly step = signal<Step>('search');
  protected readonly secondsLeft = signal(SEARCH_S);
  private clock: ReturnType<typeof setInterval> | undefined;
  private readonly found = signal<readonly UniOverVacuumFound[]>([]);
  /** The ones that can be chosen first. */
  protected readonly rows = computed(() => {
    const connected = this.store.units() ?? [];
    return named(
      [...this.found()].sort((a, b) => Number(b.known) - Number(a.known)),
      $localize`:@@vacuum.found.nameless:Aparelho sem Nome`,
    ).map((robot) => ({ ...robot, connected: connected.some(({ id }) => id === robot.id) }));
  });
  protected readonly foundTitle = computed(() => {
    if (this.rows().length === 0) return $localize`:@@vacuum.found.none:Nenhum Robô Encontrado`;
    return this.rows()[0].known
      ? $localize`:@@vacuum.found.title:Escolha o Robô`
      : $localize`:@@vacuum.found.unknown:Nenhum Robô Compatível`;
  });
  private readonly robot = signal('');

  /** The place of the step on the way to the project, from 1; none in the other steps. */
  protected readonly place = computed(() => PROJECT_STEPS.indexOf(this.step()) + 1);
  protected readonly steps = PROJECT_STEPS.length;
  protected readonly accessId = signal('');
  protected readonly secret = signal('');
  protected readonly regions = REGIONS;
  protected readonly region = signal(REGIONS[0]);
  protected readonly regionTitle = $localize`:@@vacuum.region:Região`;
  protected readonly choosingRegion = signal(false);
  protected readonly busy = signal(false);
  /** Why the last search or the last try failed. */
  protected readonly failure = signal<{ readonly text: string; readonly old: boolean } | null>(
    null,
  );
  protected readonly ready = computed(() => {
    const secret = this.secret().trim();
    return this.step() === 'key'
      ? secret.length === KEY_LENGTH
      : secret !== '' && this.accessId().trim() !== '';
  });

  constructor() {
    registerUnsavedWork(() => this.secret() !== '' || this.accessId() !== '');
    inject(DestroyRef).onDestroy(() => {
      this.gone = true;
      clearInterval(this.clock);
    });
  }

  ngOnInit(): void {
    void this.search();
  }

  protected async search(): Promise<void> {
    this.go('search');
    this.secondsLeft.set(SEARCH_S);
    clearInterval(this.clock);
    this.clock = setInterval(
      () => this.secondsLeft.update((seconds) => Math.max(0, seconds - 1)),
      1_000,
    );
    let failure: string | null = null;
    this.found.set([]);
    try {
      this.found.set(await this.store.search());
    } catch (error) {
      failure = searchFailureText(vacuumErrorCode(error));
    }
    clearInterval(this.clock);
    if (this.gone) return;
    this.go('found');
    if (failure) this.fail(failure);
  }

  protected choose({ id, connected }: { id: string; connected: boolean }): void {
    if (connected) {
      this.connected.emit(id);
      return;
    }
    this.robot.set(id);
    this.go(this.store.readsProjects ? 'pair' : 'key');
  }

  protected next(): void {
    this.go(PROJECT_STEPS[this.place()]);
  }

  protected back(): void {
    if (this.step() === 'key' && this.store.readsProjects) this.go('pair');
    else this.go(this.place() > 1 ? PROJECT_STEPS[this.place() - 2] : 'found');
  }

  protected go(step: Step): void {
    this.step.set(step);
    this.failure.set(null);
    this.secret.set('');
    this.focus(() => this.title());
  }

  protected pickRegion(id: string): void {
    this.region.set(REGIONS.find((region) => region.id === id) ?? REGIONS[0]);
  }

  protected async send(event: Event): Promise<void> {
    event.preventDefault();
    if (this.busy() || !this.ready()) return;
    const secret = this.secret().trim();
    const access: VacuumAccess =
      this.step() === 'key'
        ? { key: secret }
        : { accessId: this.accessId().trim(), accessSecret: secret, region: this.region().id };
    this.secret.set('');
    this.failure.set(null);
    this.busy.set(true);
    const answer = await this.store.connect(this.robot(), access);
    this.busy.set(false);
    if (this.gone) return;
    if ('id' in answer) this.connected.emit(answer.id);
    else this.fail(failureText(answer.code), answer.code === 'not_found');
  }

  private fail(text: string, old = false): void {
    this.failure.set({ text, old });
    this.focus(() => this.alert());
  }

  /** The screen reader reads the new step, or why it failed. */
  private focus(target: () => ElementRef<HTMLElement> | undefined): void {
    afterNextRender(() => target()?.nativeElement.focus(), { injector: this.injector });
  }
}
