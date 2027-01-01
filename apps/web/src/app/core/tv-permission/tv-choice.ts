import { HttpErrorResponse } from '@angular/common/http';
import { InjectionToken } from '@angular/core';
import { Router } from '@angular/router';

/** Query parameter of `/tv`: the TV to choose again for its PC, in "Conectar nova TV". */
export const TV_CHOICE_PARAM = 'escolher';

/** Whether this account may choose the TV of the PC of `tvId`. The app provides the rule of the TV module. */
export type TvChoiceRight = (tvId: string) => Promise<boolean>;

export const TV_CHOICE_RIGHT = new InjectionToken<TvChoiceRight>('TV_CHOICE_RIGHT', {
  providedIn: 'root',
  factory: () => () => Promise.resolve(false),
});

/** The PC drives another TV than the one the request named: no TV asks anything. */
export function isTvNotSelected(error: unknown): boolean {
  if (!(error instanceof HttpErrorResponse)) return false;
  return (error.error as { agentError?: unknown } | null)?.agentError === 'tv_not_selected';
}

/** What both sheets say then: to who may choose the TV of that PC, and to who may not. */
export function tvElsewhereWords(): { title: string; choose: string; ask: string } {
  return {
    title: $localize`:@@tv.elsewhere.title:O PC Está em Outra TV`,
    choose: $localize`:@@tv.elsewhere.choose:Escolha esta TV e tente de novo.`,
    ask: $localize`:@@tv.elsewhere.ask:Peça a quem cuida do PC para escolher esta TV.`,
  };
}

export function openTvChoice(router: Router, tvId: string): void {
  void router.navigate(['/tv'], { queryParams: { [TV_CHOICE_PARAM]: tvId } });
}
