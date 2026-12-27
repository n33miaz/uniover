import { Signal, computed } from '@angular/core';
import type { TvShortcut } from '../../data/tv-types';
import {
  LivreAppRow,
  appRows,
  buildConfig,
  controlPackages,
  groupApps,
  previewApps,
  sameConfig,
} from './livre-config';
import type { LivreBlock } from './livre-store-types';
import { DEFAULT_LIVRE_CONFIG, LivreConfig, TvLivreView, launcherOutdated } from './livre-types';

/** Os signals do `TvLivreStore` de que as respostas abaixo saem. */
export interface LivreSources {
  readonly view: Signal<TvLivreView | null>;
  readonly draft: Signal<LivreConfig | null>;
  readonly shortcuts: Signal<readonly TvShortcut[]>;
  /** Os atalhos são da leitura de agora (e não da visita anterior). */
  readonly shortcutsCurrent: Signal<boolean>;
  /** A configuração foi guardada, mas a TV não a aplicou. */
  readonly unapplied: Signal<boolean>;
  /** A versão publicada que se conhecia quando "Atualizar" instalou o que havia e o launcher seguiu atrás. */
  readonly staleUpdate: Signal<{ readonly published: string | null } | null>;
}

/** O que as telas do TV Livre perguntam ao estado: só leitura, calculado a partir dos signals do `TvLivreStore`. */
export class LivreDerived {
  constructor(private readonly from: LivreSources) {}

  /**
   * O tempo do Modo Dormir vale na hora, sem "Aplicar": o agente aceita o tempo no pedido de dormir e o launcher da TV sabe
   * usá-lo (nível 2). Sem isso o tempo continua indo no rascunho e só vale depois de "Aplicar na TV", como antes.
   */
  readonly quickSleep = computed(() => {
    const view = this.from.view();
    return view !== null && view.extended && (view.launcherLevel ?? 0) >= 2;
  });

  /** Os ajustes que só o launcher de nível 2 conhece (Rede, Entradas, nome na tela da TV) fazem efeito. */
  readonly launcherExtras = computed(() => (this.from.view()?.launcherLevel ?? 0) >= 2);

  /** Há launcher mais novo para instalar: a publicação passou a versão instalada ou, sem comparar, o nível está atrás. */
  readonly updateAvailable = computed(() => {
    const view = this.from.view();
    if (view === null || !launcherOutdated(view)) return false;
    const stale = this.from.staleUpdate();
    if (stale === null) return true;
    return view.publishedVersion !== null && view.publishedVersion !== stale.published;
  });

  /** O TV Livre pode mexer na TV agora: o agente está ao alcance e a TV é compatível. */
  readonly canUse = computed(() => {
    const view = this.from.view();
    return view !== null && view.available && view.supported !== false;
  });

  /** O motivo de não poder mexer na TV, ou `null` se pode (ou se ainda não se sabe nada). */
  readonly block = computed<LivreBlock | null>(() => {
    const view = this.from.view();
    if (view === null) return null;
    if (view.supported === false) return 'unsupported';
    return view.available ? null : 'offline';
  });

  /** "Voltar ao Original" fica sempre à vista quando a TV é compatível, mesmo com o agente fora do ar (então desligado). */
  readonly restoreVisible = computed(() => {
    const view = this.from.view();
    return view !== null && view.supported !== false;
  });

  private readonly rows = computed<LivreAppRow[]>(() => {
    const view = this.from.view();
    const draft = this.from.draft();
    return view && draft ? appRows(view.apps, this.from.shortcuts(), draft) : [];
  });

  /** Os apps para escolher e ordenar: escolhidos (na ordem da Home), os outros e os de fábrica. */
  readonly groups = computed(() => {
    return groupApps(this.rows(), this.from.draft() ?? DEFAULT_LIVRE_CONFIG);
  });

  /** Os apps da fileira do controle que a Home da TV pode ter (vazio até os atalhos chegarem). */
  readonly controlApps = computed(() => {
    const view = this.from.view();
    return view && this.from.shortcutsCurrent()
      ? controlPackages(this.from.shortcuts(), view.apps)
      : [];
  });

  /** "Usar os apps do controle" muda alguma coisa: há apps do controle e a Home ainda não é igual a eles. */
  readonly canUseControlApps = computed(() => {
    const draft = this.from.draft();
    const wanted = this.controlApps();
    if (draft === null || wanted.length === 0) return false;
    return JSON.stringify(draft.apps.items) !== JSON.stringify(wanted);
  });

  /** O que a Home mostrará na TV, na ordem do launcher; é o que a pré-visualização desenha. */
  readonly preview = computed(() => {
    const draft = this.from.draft();
    return draft ? previewApps(draft, this.rows()) : [];
  });

  /** Há mudança que ainda não foi enviada à TV (o rascunho difere da configuração guardada). */
  readonly dirty = computed(() => {
    const view = this.from.view();
    const draft = this.from.draft();
    if (!view || !draft) return false;
    const context = { hasPhoto: view.hasPhoto, apps: view.apps };
    return !sameConfig(buildConfig(draft, context), buildConfig(view.config, context));
  });

  /**
   * Há o que levar à TV: uma mudança que ainda não foi enviada ou uma configuração guardada que a TV não aplicou. É a
   * pergunta da barra "Aplicar na TV". A falha de aplicar só é lembrada enquanto a tela não é refeita: o estado que o
   * servidor devolve não diz qual revisão está guardada, só a última aplicada.
   */
  readonly pending = computed(() => this.dirty() || this.from.unapplied());
}
