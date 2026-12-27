import { computed, inject } from '@angular/core';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { PcSharing } from './pc-sharing';
import {
  PC_KEY_V2_CAPABILITY,
  PC_TEXT_V2_CAPABILITY,
  PC_TEXT_V3_CAPABILITY,
  PC_TARGET_CAPABILITY,
  PC_CLICK_V2_CAPABILITY,
  PC_ZOOM_CAPABILITY,
  PC_POWER_V2_CAPABILITY,
  PC_HIBERNATE_CAPABILITY,
  PC_LID_CAPABILITY,
  PC_POWER_CANCEL_CAPABILITY,
  PC_MEDIA_STATE_CAPABILITY,
  PC_CLIPBOARD_CAPABILITY,
  PC_VOLUME_CAPABILITY,
} from './pc-types';

/** What the PC agent declared it can do, limited to what its owner shared; `PcStore` extends it. */
export abstract class PcStoreCapabilities {
  protected readonly availability = inject(PcAvailability);
  private readonly sharing = inject(PcSharing);

  /**
   * O que o agente do PC declarou além do básico; vazio com um agente anterior ou antes da primeira leitura. Num PC de outra pessoa,
   * só o que ela liberou.
   */
  readonly capabilities = computed(() => this.sharing.limit(this.availability.capabilities()));
  /** O agente entende `pc.key.v2` (teclas novas, repetição, segurar modificador). */
  readonly supportsKeyV2 = computed(() => this.capabilities().includes(PC_KEY_V2_CAPABILITY));
  /** O agente entende `pc.text.v2` (apagar, digitar e apertar uma tecla num pedido só). */
  readonly supportsTextV2 = computed(() => this.capabilities().includes(PC_TEXT_V2_CAPABILITY));
  /** O agente entende `pc.text.v3` (quebra de linha e tabulação dentro do texto: o texto colado vai inteiro, em ordem). */
  readonly supportsTextV3 = computed(() => this.capabilities().includes(PC_TEXT_V3_CAPABILITY));
  /** O agente confere o programa da frente (`target`): só então os controles por programa mandam tecla. */
  readonly supportsTarget = computed(() => this.capabilities().includes(PC_TARGET_CAPABILITY));
  /** O agente entende `pc.click.v2` (clique com modificadores e com o intervalo do toque anterior). */
  readonly supportsClickV2 = computed(() => this.capabilities().includes(PC_CLICK_V2_CAPABILITY));
  /** O agente entende `pc.pointer.zoom.v1` (a pinça vira Ctrl e a roda do mouse). */
  readonly supportsZoom = computed(() => this.capabilities().includes(PC_ZOOM_CAPABILITY));
  /** O agente entende `pc.power.v2`: reiniciar, encerrar a sessão e apagar o monitor. */
  readonly supportsPowerV2 = computed(() => this.capabilities().includes(PC_POWER_V2_CAPABILITY));
  /** O PC hiberna: o agente só o declara com a hibernação ligada nele (e com a `pc.power.v2`). */
  readonly supportsHibernate = computed(
    () => this.supportsPowerV2() && this.capabilities().includes(PC_HIBERNATE_CAPABILITY),
  );
  /** O PC tem tampa, e o agente lê e troca o que acontece quando ela fecha. */
  readonly supportsLid = computed(() => this.capabilities().includes(PC_LID_CAPABILITY));
  /** O agente cancela só a contagem que o app mostra (e, por consequência, desliga ou reinicia sem forçar). */
  readonly supportsPowerCancel = computed(() =>
    this.capabilities().includes(PC_POWER_CANCEL_CAPABILITY),
  );
  /** O agente diz o que o Windows está tocando ("Tocando agora"). */
  readonly supportsNowPlaying = computed(() =>
    this.capabilities().includes(PC_MEDIA_STATE_CAPABILITY),
  );
  /** O agente lê e troca o texto da área de transferência do PC. */
  readonly supportsClipboard = computed(() =>
    this.capabilities().includes(PC_CLIPBOARD_CAPABILITY),
  );
  /** O agente entende `pc.volume.v1` (volume absoluto) e avisa o nível de agora. */
  readonly supportsVolume = computed(() => this.capabilities().includes(PC_VOLUME_CAPABILITY));
}
