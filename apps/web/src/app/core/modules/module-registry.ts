import { DOCUMENT, Injectable, inject } from '@angular/core';
import { readUniOverVacuum } from '../native/native-plugins';
import { ClimateAvailability } from './climate-availability';
import { PcAvailability } from './pc-availability';
import { ScopedModuleSlug } from './module-slugs';
import { VacuumAvailability } from './vacuum-availability';

/** `off`: a API está com o módulo desligado. Ele não existe para a pessoa, nem como "em breve". */
export type ModuleStatus = 'available' | 'soon' | 'off';
export type ModuleIconName =
  | 'tv'
  | 'activity'
  | 'launcher'
  | 'bag'
  | 'health'
  | 'monitor'
  | 'network'
  | 'backup'
  | 'bell'
  | 'desktop'
  | 'video';
/** Every icon of the catalogue: the ones Configurações draws too, and the ones only Início draws. */
export type ModuleIcon = ModuleIconName | 'climate' | 'vacuum';
export type WidgetSize = 'small' | 'wide';

export interface ModuleDefinition {
  readonly id: string;
  /**
   * Primeiro segmento do caminho; também é o escopo do manifest do módulo. Só módulo que já tem tela tem `slug`
   * (o Controle do PC tem, mesmo aparecendo como "Em Breve" para a conta sem computador): um módulo apenas planejado
   * não ganha rota, manifest nem escopo no service worker, e a Início o mostra sem link.
   */
  readonly slug?: ScopedModuleSlug;
  /** Caminho de uma tela dentro de outro módulo ou do app principal, sem manifest nem escopo próprios. */
  readonly route?: string;
  /**
   * O módulo só deixa de ser "Em Breve" quando a conta tem o que ele precisa: `pc-agent` pede um computador DELA com o controle
   * do PC ligado. Enquanto isso o cartão fica como planejado, sem link.
   */
  readonly liveWith?: 'pc-agent';
  readonly title: string;
  /** Uma linha que diz para que serve o módulo (ou para que vai servir, quando ainda é "em breve"). */
  readonly description: string;
  /** Ação principal mostrada no bloco da Início; só existe junto com o `slug` ou com a `route`. */
  readonly actionLabel?: string;
  readonly icon: ModuleIcon;
  readonly status: ModuleStatus;
  readonly defaultSize: WidgetSize;
}

/** O Ar mora no app principal, como as Compras; o `status` acompanha o que a API disse do módulo. */
function climateModule(climate: ClimateAvailability): ModuleDefinition {
  return {
    id: 'climate',
    route: '/ar',
    title: $localize`:@@module.climate.title:Ar`,
    description: $localize`:@@home.module.climate-hint:Temperatura, modo e horário de desligar`,
    actionLabel: $localize`:@@module.climate.action:Abrir controle`,
    icon: 'climate',
    get status() {
      return climate.available() ? 'available' : 'off';
    },
    defaultSize: 'small',
  };
}

/** The robot vacuums: where the app controls them by itself, and where the account has one that a PC may command. */
function vacuumModule(win: Window | null, byPc: VacuumAvailability): ModuleDefinition {
  return {
    id: 'vacuum',
    route: '/aspirador',
    title: $localize`:@@module.vacuum.title:Aspirador`,
    description: $localize`:@@home.module.vacuum-hint:Limpar, voltar à base e bateria`,
    actionLabel: $localize`:@@module.vacuum.action:Abrir controle`,
    icon: 'vacuum',
    get status() {
      return (win && readUniOverVacuum(win)) || byPc.available() ? 'available' : 'off';
    },
    defaultSize: 'small',
  };
}

/**
 * Catálogo dos módulos do app. Cada módulo novo entra aqui; a Início e os ajustes leem daqui, e o service worker
 * lê só `module-slugs.ts` (que lista os módulos que já têm tela). A ordem é a padrão da Início: o que já abre
 * primeiro, depois o que está a caminho, na ordem do plano.
 */
@Injectable({ providedIn: 'root' })
export class ModuleRegistry {
  private readonly pcAvailability = inject(PcAvailability);

  readonly modules: readonly ModuleDefinition[] = [
    {
      id: 'tv',
      slug: 'tv',
      title: $localize`:@@module.tv.title:TV`,
      description: $localize`:@@home.module.tv-hint:Ligar, volume, canais e apps`,
      actionLabel: $localize`:@@module.tv.action:Abrir controle`,
      icon: 'tv',
      status: 'available',
      defaultSize: 'small',
    },
    {
      id: 'training',
      slug: 'treino',
      title: $localize`:@@module.training.title:Treino`,
      description: $localize`:@@home.module.training-hint:Fichas, séries e progresso`,
      actionLabel: $localize`:@@module.training.action:Ver treino`,
      icon: 'activity',
      status: 'available',
      defaultSize: 'small',
    },
    {
      id: 'shopping',
      // Mora dentro do app principal (sem manifest nem escopo próprios), como o Controle do PC.
      route: '/compras',
      title: $localize`:@@module.shopping.title:Compras`,
      description: $localize`:@@home.module.shopping-hint:Lista da casa e mercado`,
      actionLabel: $localize`:@@module.shopping.action:Abrir compras`,
      icon: 'bag',
      status: 'available',
      defaultSize: 'small',
    },
    {
      id: 'videos',
      route: '/videos',
      title: $localize`:@@module.videos.title:Vídeos`,
      description: $localize`:@@home.module.videos-hint:Links salvos do Android`,
      actionLabel: $localize`:@@module.videos.action:Abrir caixa`,
      icon: 'video',
      status: 'available',
      defaultSize: 'small',
    },
    climateModule(inject(ClimateAvailability)),
    vacuumModule(inject(DOCUMENT).defaultView, inject(VacuumAvailability)),
    {
      id: 'health',
      title: $localize`:@@module.health.title:Saúde e Eventos`,
      description: $localize`:@@module.health.hint:Aparelhos e linha do tempo`,
      icon: 'health',
      status: 'soon',
      defaultSize: 'small',
    },
    {
      id: 'monitor',
      title: $localize`:@@module.monitor.title:Monitor dos Serviços`,
      description: $localize`:@@module.monitor.hint:Seus serviços na internet`,
      icon: 'monitor',
      status: 'soon',
      defaultSize: 'small',
    },
    {
      id: 'network',
      title: $localize`:@@module.network.title:Rede da Casa`,
      description: $localize`:@@module.network.hint:A rede de casa num lugar só`,
      icon: 'network',
      status: 'soon',
      defaultSize: 'small',
    },
    {
      id: 'backup',
      title: $localize`:@@module.backup.title:Backup de Fotos`,
      description: $localize`:@@module.backup.hint:Cópia das fotos do Android`,
      icon: 'backup',
      status: 'soon',
      defaultSize: 'small',
    },
    {
      id: 'notifications',
      title: $localize`:@@module.notifications.title:Avisos`,
      description: $localize`:@@module.notifications.hint:Avisos e notificações`,
      icon: 'bell',
      status: 'soon',
      defaultSize: 'small',
    },
    {
      id: 'pc',
      slug: 'pc',
      liveWith: 'pc-agent',
      title: $localize`:@@module.pc.title:PC`,
      description: $localize`:@@module.pc.hint:Mouse, teclado, mídia e energia`,
      actionLabel: $localize`:@@module.pc.action:Abrir controle`,
      icon: 'desktop',
      status: 'soon',
      defaultSize: 'small',
    },
  ];

  find(id: string): ModuleDefinition | undefined {
    return this.modules.find((module) => module.id === id);
  }

  /**
   * O que o módulo é agora: o do catálogo, exceto o que depende da conta (`liveWith`), que passa a "disponível" quando a conta
   * tem o que ele precisa. Quem desenha a Início e a folha de edição pergunta aqui, nunca ao campo `status`.
   */
  statusOf(module: ModuleDefinition): ModuleStatus {
    if (module.liveWith === 'pc-agent' && this.pcAvailability.available()) return 'available';
    return module.status;
  }

  /** Caminho da tela do módulo, ou `null` enquanto ele é só planejado (sem rota para abrir). */
  path(module: ModuleDefinition): string | null {
    if (this.statusOf(module) !== 'available') return null;
    return module.route ?? (module.slug ? `/${module.slug}` : null);
  }
}
