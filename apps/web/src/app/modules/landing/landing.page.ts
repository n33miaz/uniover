import { Component, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { BRAND_MARK } from '../../core/brand/brand-mark';
import { bootVariantFor } from '../../core/pwa/boot-variant';
import { prefersCalm } from './in-view';
import { LandingPhone } from './landing-phone';
import { PcScene } from './pc-scene';
import { SecurityScene } from './security-scene';
import { TrainingScene } from './training-scene';
import { TvScene } from './tv-scene';

/**
 * Página pública `/conhecer`, e também a raiz do site para quem não entrou: apresenta a TV, o PC e o Treino com uma cena que
 * a pessoa usa ali mesmo. Fica fora da casca, não pede conta e não fala com a API (em `/conhecer` nem a sessão é conferida;
 * na raiz, só o guarda a confere); os dados das cenas são de mentira.
 */
@Component({
  selector: 'app-landing-page',
  imports: [LandingPhone, PcScene, RouterLink, SecurityScene, TrainingScene, TvScene],
  templateUrl: './landing.page.html',
  styleUrl: './landing.page.css',
})
export class LandingPage {
  /** O esqueleto de abertura sai quando a página anuncia o desenho do endereço em que está. */
  protected readonly ready = bootVariantFor(inject(Router).url);
  protected readonly mark = BRAND_MARK;
  protected readonly modules = [
    { id: 'tv', icon: '/tv/favicon.svg', name: $localize`:@@landing.tv.title:TV` },
    { id: 'pc', icon: '/pc/favicon.svg', name: $localize`:@@landing.pc.title:PC` },
    {
      id: 'treino',
      icon: '/treino/favicon.svg',
      name: $localize`:@@landing.training.title:Treino`,
    },
  ];
  protected readonly steps = [
    {
      title: $localize`:@@landing.start.invite:Abra o Convite`,
      text: $localize`:@@landing.start.invite-text:Crie a sua senha pelo link que você recebeu. O Treino já funciona.`,
    },
    {
      title: $localize`:@@landing.start.pc:Instale no PC`,
      text: $localize`:@@landing.start.pc-text:Entre na sua conta e baixe o programa no Windows. Com o PC ligado, ele também fala com a TV.`,
    },
    {
      title: $localize`:@@landing.start.tv:Libere a TV`,
      text: $localize`:@@landing.start.tv-text:Na TV Android, aceite o aviso que aparece na tela.`,
    },
  ];
  /** Só entra aqui o que o código ou um teste do projeto sustenta. */
  protected readonly protections = [
    {
      icon: 'M4 7h16v11H4zM4 7l8 7 8-7',
      title: $localize`:@@landing.safe.invite:Só com Convite`,
      text: $localize`:@@landing.safe.invite-text:O link vale uma vez e expira.`,
    },
    {
      icon: 'M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3',
      title: $localize`:@@landing.safe.password:Senha Embaralhada`,
      text: $localize`:@@landing.safe.password-text:O servidor guarda um resumo (PBKDF2), nunca a senha.`,
    },
    {
      icon: 'M3 5h18v11H3zM9 20h6M9 10l2 2 4-4',
      title: $localize`:@@landing.safe.pc:PC Só com Aprovação`,
      text: $localize`:@@landing.safe.pc-text:Um computador novo só entra na conta de quem o instala. O código de outro lugar espera o seu sim.`,
    },
    {
      icon: 'M4 12a8 8 0 1 0 16 0 8 8 0 1 0-16 0M6 6l12 12',
      title: $localize`:@@landing.safe.tracker:Sem Rastreador`,
      text: $localize`:@@landing.safe.tracker-text:O app só pode falar com o próprio UniOver. No navegador, a aba Rede mostra.`,
    },
  ];
  /** Onde o serviço roda, em termos gerais: sem nome de fornecedor, e só o que `docs/security/overview.md` sustenta. */
  protected readonly infra = [
    {
      title: $localize`:@@landing.infra.cloud:Nuvem Gerenciada`,
      text: $localize`:@@landing.infra.cloud-text:O app e o banco de dados rodam em serviços de nuvem separados, em data centers de provedores.`,
    },
    {
      title: $localize`:@@landing.infra.edge:Borda da Hospedagem`,
      text: $localize`:@@landing.infra.edge-text:A conexão cifrada (TLS) termina na borda da hospedagem, configurada no painel do provedor.`,
    },
    {
      title: $localize`:@@landing.infra.tls:Conexão Cifrada`,
      text: $localize`:@@landing.infra.tls-text:Depois da primeira visita, o navegador passa a usar só HTTPS (HSTS por um ano, sem pré-carga), e o programa do PC recusa endereço sem HTTPS (a única exceção, ligada à mão para desenvolvimento, é uma API rodando no próprio PC).`,
    },
    {
      title: $localize`:@@landing.infra.keys:Chaves Trocáveis`,
      text: $localize`:@@landing.infra.keys-text:A sessão dura 10 minutos e se renova sozinha. A chave que a assina pode ser trocada sem derrubar ninguém.`,
    },
  ];
  /** O que já resiste a computador quântico, o que não resiste e o plano: nada além do verificado no documento. */
  protected readonly quantum = [
    {
      state: 'ready',
      label: $localize`:@@landing.quantum.ready-label:Já resiste`,
      title: $localize`:@@landing.quantum.ready:Sessões, Segredos e Conexões`,
      text: $localize`:@@landing.quantum.ready-text:As sessões e os segredos usam HMAC-SHA-256 e SHA-256, com 256 bits. A conexão com o site e o canal direto do PC combinam a troca de chaves clássica com uma pós-quântica (X25519MLKEM768) quando o navegador oferece as duas.`,
    },
    {
      state: 'classic',
      label: $localize`:@@landing.quantum.classic-label:Ainda é clássica`,
      title: $localize`:@@landing.quantum.classic:Assinaturas e Certificados`,
      text: $localize`:@@landing.quantum.classic-text:O certificado do site, as passkeys e, no canal direto do PC, os certificados e a prova do aparelho usam chave pública clássica, que planos nacionais, como o dos EUA, preveem trocar até 2035. A assinatura das atualizações, ainda não ativada, também é clássica. A troca é preventiva.`,
    },
    {
      state: 'plan',
      label: $localize`:@@landing.quantum.plan-label:Plano`,
      title: $localize`:@@landing.quantum.plan:O Que Vem a Seguir`,
      text: $localize`:@@landing.quantum.plan-text:Migrar a assinatura das atualizações e trocar o certificado quando houver emissor e navegador para isso. Ainda não está feito.`,
    },
  ];
  /** A inclinação do palco de abertura, de -1 a 1 em cada eixo, conforme o mouse. */
  protected readonly lean = signal({ x: 0, y: 0 });

  protected follow(event: PointerEvent): void {
    if (event.pointerType !== 'mouse' || prefersCalm()) return;
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    this.lean.set({
      x: ((event.clientX - box.left) / box.width) * 2 - 1,
      y: ((event.clientY - box.top) / box.height) * 2 - 1,
    });
  }

  /** Leva à cena e põe o foco no título dela, para o teclado e o leitor de tela seguirem dali. */
  protected show(id: string): void {
    const title = document.getElementById(id);
    title?.focus({ preventScroll: true });
    title?.parentElement?.scrollIntoView({ behavior: prefersCalm() ? 'auto' : 'smooth' });
  }
}
