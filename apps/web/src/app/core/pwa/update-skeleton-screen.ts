import { bootVariantFor } from './boot-variant';
import { tvScreenMarker } from './update-skeleton-marker';

/**
 * O marcador que a página de destino publica no documento antes que o esqueleto possa sair: um por família de
 * telas (`tv`, `pc`, `compras`, `treino`, `settings-data`, `detail`) e um por endereço nas exceções.
 * Lê o endereço do navegador, e não o do roteador: um guarda que redireciona muda a tela que vai aparecer sem
 * trocar o desenho no meio da espera.
 */
export function screenMarkerFor(pathname: string): string {
  const variant = bootVariantFor(pathname);
  if (variant === 'tv') return tvScreenMarker(pathname);
  if (variant.startsWith('pc-')) return 'pc';
  if (variant.includes('shopping')) return 'shopping';
  if (variant.startsWith('training-')) return 'training';
  if (
    variant === 'settings-system' ||
    variant === 'settings-people' ||
    variant === 'settings-audit' ||
    variant === 'settings-devices'
  )
    return 'settings-data';
  if (
    variant === 'settings-security' ||
    variant === 'settings-siri' ||
    variant === 'settings-about' ||
    variant === 'settings-credits'
  )
    return 'detail';
  return variant;
}

/**
 * Aguarda a página de destino publicar o seu marcador (`data-screen-ready` ou `data-screen-skeleton`) no corpo do
 * documento, e avisa quando isso acontece. Enquanto espera, o esqueleto segue cobrindo a tela.
 */
export class ScreenMarkerGate {
  private readyObserver: MutationObserver | undefined;

  constructor(
    private readonly doc: Document,
    private readonly pathname: () => string,
  ) {}

  /** O marcador da página atual já está no documento? */
  hasMarker(): boolean {
    const marker = screenMarkerFor(this.pathname());
    return !!this.doc.querySelector(
      `[data-screen-ready="${marker}"], [data-screen-skeleton="${marker}"]`,
    );
  }

  /** Observe o corpo até o marcador aparecer, quando avisa via `whenReady`. */
  watch(whenReady: () => void): void {
    this.stop();
    this.readyObserver = new MutationObserver(() => {
      if (this.hasMarker()) whenReady();
    });
    this.readyObserver.observe(this.doc.body, { attributes: true, childList: true, subtree: true });
  }

  /** Para de observar: marcado ou não, nada mais dispara o callback. */
  stop(): void {
    this.readyObserver?.disconnect();
    this.readyObserver = undefined;
  }
}
