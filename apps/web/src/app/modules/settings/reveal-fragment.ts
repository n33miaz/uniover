import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injector, afterNextRender, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';

/** O que diz que a pessoa já assumiu a tela: a partir daí nada mais rola sozinho. */
const HANDS_ON = ['pointerdown', 'touchstart', 'wheel', 'keydown'] as const;

/**
 * Abre a tela já na opção pedida pelo endereço (`#password-title`): rola até o título dela, desdobra o que a esconde e lhe dá
 * o foco. As listas de cima chegam da API depois e empurram o resto, então a opção é seguida enquanto a tela cresce, por
 * `followMs` no máximo e só até a pessoa tocar em algo. Chame no construtor da tela.
 */
export function revealFragment(followMs = 4_000): void {
  const doc = inject(DOCUMENT);
  const injector = inject(Injector);
  const route = inject(ActivatedRoute, { optional: true });
  let stop = () => undefined as void;

  route?.fragment.pipe(takeUntilDestroyed()).subscribe((id) => {
    stop();
    if (id) afterNextRender(() => (stop = follow(doc, id, followMs)), { injector });
  });
  inject(DestroyRef).onDestroy(() => stop());
}

function follow(doc: Document, id: string, followMs: number): () => void {
  const win = doc.defaultView;
  let focused = false;
  const place = () => {
    const target = doc.getElementById(id);
    if (!target) return;
    // A dobra em volta da opção, ou a que vem logo depois do título dela.
    const fold = target.closest('details') ?? target.nextElementSibling;
    if (fold instanceof HTMLDetailsElement) fold.open = true;
    target.scrollIntoView?.({ block: 'start' });
    if (focused) return;
    focused = true;
    if (target.tabIndex < 0) target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
  };
  if (!win || typeof win.ResizeObserver !== 'function') {
    place();
    return () => undefined;
  }
  // A primeira chamada do observador vem depois da casca pôr o foco no título da tela: a opção pedida vence.
  const observer = new win.ResizeObserver(place);
  const stop = () => {
    observer.disconnect();
    clearTimeout(timer);
    for (const type of HANDS_ON) win.removeEventListener(type, stop, true);
  };
  const timer = setTimeout(stop, followMs);
  for (const type of HANDS_ON) win.addEventListener(type, stop, { capture: true, passive: true });
  observer.observe(doc.body);
  return stop;
}
