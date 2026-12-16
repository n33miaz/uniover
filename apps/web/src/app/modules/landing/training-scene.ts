import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { InView } from './in-view';
import { LandingPhone } from './landing-phone';

const SETS = 4;
const BAR_KG = 20;
const REST_SECONDS = 30;
const PLATES = [20, 15, 10, 5, 2.5, 1.25];
const decimal = (value: number) => value.toLocaleString('pt-BR');

/** Uma série de mentira com as regras do treino: a carga monta a barra, a série registrada começa o descanso. */
@Component({
  selector: 'app-landing-training-scene',
  imports: [LandingPhone],
  templateUrl: './training-scene.html',
  styleUrls: ['./scene.css', './training-scene.css'],
  providers: [InView],
})
export class TrainingScene {
  protected readonly view = inject(InView);
  protected readonly sets = Array.from({ length: SETS }, (_, at) => at);
  protected readonly ticks = Array.from({ length: 60 }, (_, at) => at);
  protected readonly kg = signal(60);
  protected readonly reps = signal(10);
  protected readonly log = signal<readonly string[]>([]);
  protected readonly rest = signal<{ left: number; total: number } | null>(null);
  protected readonly kgText = computed(() => decimal(this.kg()));
  protected readonly done = computed(() => this.log().length === SETS);
  protected readonly current = computed(() => Math.min(this.log().length + 1, SETS));
  protected readonly clock = computed(() => {
    const left = this.rest()?.left ?? 0;
    return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  });
  protected readonly lit = computed(() => {
    const rest = this.rest();
    return rest ? (rest.left / rest.total) * this.ticks.length : 0;
  });
  /** As anilhas de um lado da barra, da maior para a menor. */
  protected readonly plates = computed(() => {
    let side = (this.kg() - BAR_KG) / 2;
    return PLATES.flatMap((plate) => {
      const count = Math.floor(side / plate);
      side -= count * plate;
      return Array.from({ length: count }, (_, at) => ({ id: `${plate}-${at}`, plate }));
    });
  });
  protected readonly status = computed(() => {
    if (this.done()) return $localize`:@@landing.training.done:Treino concluído.`;
    if (this.rest()) return $localize`:@@landing.training.resting:Série registrada. Descanse.`;
    const side = decimal((this.kg() - BAR_KG) / 2);
    return $localize`:@@landing.training.side:Barra de 20 kg com ${side}:side: kg de cada lado.`;
  });

  constructor() {
    const heavier = () => this.load(2.5);
    const lighter = () => this.load(-2.5);
    this.view.demo(heavier, heavier, heavier, heavier, lighter, lighter, lighter, lighter);
    // O relógio só anda com a cena à vista: fora da tela, nada trabalha.
    const clock = setInterval(() => this.view.visible() && this.tick(), 1000);
    inject(DestroyRef).onDestroy(() => clearInterval(clock));
  }

  protected load(step: number): void {
    this.kg.update((kg) => Math.min(100, Math.max(BAR_KG, kg + step)));
  }

  protected repeat(step: number): void {
    this.reps.update((reps) => Math.min(20, Math.max(1, reps + step)));
  }

  /** O botão principal: conclui a série, pula o descanso ou recomeça. */
  protected advance(): void {
    if (this.done()) this.log.set([]);
    else if (this.rest()) this.rest.set(null);
    else {
      this.log.update((log) => [...log, `${this.kgText()} kg x ${this.reps()}`]);
      if (!this.done()) this.rest.set({ left: REST_SECONDS, total: REST_SECONDS });
    }
  }

  protected extend(): void {
    this.rest.update((rest) => rest && { left: rest.left + 15, total: rest.total + 15 });
  }

  private tick(): void {
    this.rest.update((rest) => (rest && rest.left > 1 ? { ...rest, left: rest.left - 1 } : null));
  }
}
