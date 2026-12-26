import { Component, input, model } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AdminMark } from '../../shared/ui/admin-mark';
import type { TvPeopleChanges, TvPerson } from './tv-people';

/** As pessoas diante de uma TV, cada uma com um interruptor. Não pede nada à API: só diz o que mudou na tela. */
@Component({
  selector: 'app-tv-people-rows',
  imports: [AdminMark, RouterLink],
  templateUrl: './tv-people-rows.html',
  styleUrl: './tv-people-rows.css',
})
export class TvPeopleRows {
  readonly people = input.required<readonly TvPerson[]>();
  readonly disabled = input(false);
  /** Só o que está diferente do que a API disse, por conta. */
  readonly changes = model.required<TvPeopleChanges>();

  protected readonly nameOf = nameOf;

  protected toggle(person: TvPerson, event: Event): void {
    const uses = (event.target as HTMLInputElement).checked;
    const changes = new Map(this.changes());
    if (uses === person.uses) changes.delete(person.id);
    else changes.set(person.id, uses);
    this.changes.set(changes);
  }
}

export function nameOf(person: TvPerson): string {
  return person.name || $localize`:@@tv.share.no-name:Conta sem nome`;
}
