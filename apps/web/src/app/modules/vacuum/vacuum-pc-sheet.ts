import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  OnInit,
  afterRenderEffect,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import { CardSheet } from '../../shared/ui/card-sheet';
import { VacuumPcAccess, type VacuumPc } from './vacuum-pc-access';
import { PC_STEPS, pcLeadText, pcRefusalText, pcStateText } from './vacuum-pc-texts';
import type { VacuumUnit } from './vacuum-types';

/** "Usar pelo PC": which PCs have the key of a robot, and the way to give it or take it. */
@Component({
  selector: 'app-vacuum-pc-sheet',
  imports: [CardSheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './vacuum-pc-sheet.html',
  styleUrl: './vacuum-pc-sheet.css',
})
export class VacuumPcSheet implements OnInit {
  readonly unit = input.required<Pick<VacuumUnit, 'id' | 'name'>>();
  readonly closed = output<void>();

  protected readonly access = inject(VacuumPcAccess);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  protected readonly heading = $localize`:@@vacuum.pc.title:Usar pelo PC`;
  protected readonly reading = $localize`:@@vacuum.pc.reading:Lendo os PCs…`;

  protected readonly lead = computed(() => {
    const list = this.access.list();
    return list && pcLeadText(list);
  });
  protected readonly rows = computed(() => {
    const [list, task, failure] = [this.access.list(), this.access.task(), this.access.failure()];
    return (list?.pcs ?? []).map((pc) => ({
      ...pc,
      said: task?.slug === pc.slug ? PC_STEPS[task.step] : pcStateText(pc),
      refusal: failure?.slug === pc.slug ? pcRefusalText(failure.code) : null,
      take: pc.state === 'ready' || pc.state === 'key_changed',
      give: list?.give === 'here' && (pc.state === 'none' || pc.state === 'key_changed'),
      takeLabel: $localize`:@@vacuum.pc.take-from:Tirar do PC ${pc.name}:name:`,
      giveLabel: $localize`:@@vacuum.pc.give-to:Entregar a Chave ao PC ${pc.name}:name:`,
    }));
  });
  /** A key waits in a PC that is off, which may never be on again. */
  protected readonly waits = computed(() =>
    this.rows().some(({ state, connected }) => state === 'removing' && !connected),
  );
  /** Why there is no list. */
  protected readonly problem = computed(() => {
    const failure = this.access.failure();
    return failure && failure.slug === null ? pcRefusalText(failure.code) : null;
  });
  protected readonly progress = computed(() => {
    const task = this.access.task();
    if (task) return PC_STEPS[task.step];
    return this.access.list() || this.problem() ? '' : this.reading;
  });
  /** The PC of the last press: its row gets the focus back when the pressed button leaves. */
  private pressed: string | null = null;

  constructor() {
    const doc = inject(DOCUMENT);
    const seen = () => {
      if (doc.visibilityState === 'visible' && !this.access.task()) void this.access.read();
    };
    doc.addEventListener('visibilitychange', seen);
    inject(DestroyRef).onDestroy(() => {
      doc.removeEventListener('visibilitychange', seen);
      this.access.leave();
    });
    afterRenderEffect(() => {
      const at = this.rows().findIndex(({ slug }) => slug === this.pressed);
      const dialog = this.host.querySelector('dialog');
      if (at < 0 || !dialog?.open || dialog.contains(doc.activeElement)) return;
      const row = this.host.querySelectorAll<HTMLElement>('li')[at];
      (row.querySelector('button') ?? row).focus();
    });
  }

  ngOnInit(): void {
    void this.access.open(this.unit());
  }

  protected press(what: 'give' | 'take', { slug }: VacuumPc): void {
    this.pressed = slug;
    void this.access[what](slug);
  }
}
