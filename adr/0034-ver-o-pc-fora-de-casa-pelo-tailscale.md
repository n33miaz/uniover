# 0034. Ver o PC fora de casa pelo Tailscale

- **Status:** Substituído por 0060
- **Data:** 12/12/2026

This historical decision no longer makes a VPN a supported-path requirement. Use [ADR 0060](0060-pc-access-from-any-network.md); a VPN remains optional.

## Contexto

O controle da TV já funciona fora de casa: o celular fala com a API, a API com o agente pela conexão de saída
dele ([ADR 0007](0007-agente-por-websocket.md)) e o agente com a TV pela rede local. A tela do PC não tem
caminho pela nuvem: ela abre só sobre o canal direto WebRTC, que não usa STUN nem TURN
([ADR 0023](0023-faixa-vpn-no-canal-direto-do-pc.md)). Com o celular em 5G e o PC atrás do NAT de casa, os dois não se
alcançam. A faixa extra `pc_direct_extra_ranges` e os candidatos de VPN na resposta SDP
([ADR 0028](0028-candidatos-lan-e-vpn-na-resposta-do-pc.md)) já permitem apontar o canal para uma VPN, mas faltava
registrar qual VPN é o caminho suportado e como validar.

## Decisão

O caminho suportado para ver o PC fora de casa é o **Tailscale no plano pessoal gratuito**, instalado no celular e no PC,
com `pc_direct_extra_ranges = ["100.64.0.0/10"]` (ou `UNIOVER_PC_DIRECT_EXTRA_RANGES`) no agente.

- **Rede de um só usuário.** Só aparelhos do dono entram na tailnet. No painel do Tailscale: aprovação de aparelhos
  ligada e expiração de chave mantida.
- **Firewall.** O adaptador do Tailscale pode cair no perfil `Public`. Nesse caso o canal só abre com uma regra de entrada
  UDP para o `python.exe` do agente, limitada à faixa `100.64.0.0/10`. O instalador ainda não cria essa regra; até lá,
  o dono cria a regra ou muda o perfil da rede do adaptador.
- **Validação.** `apps/agent/tools/test-vpn-reach.ps1` mostra, sem segredos, a categoria de rede do adaptador do
  Tailscale, as faixas extras efetivas, se existe regra de entrada UDP para o agente e o resultado PASS ou FAIL.
- **Teste em 5G.** Celular com Wi-Fi desligado e Tailscale ligado: apertar teclas da TV (vão pela nuvem), abrir a tela do
  PC e conferir na trilha de auditoria a latência de cada comando; o diagnóstico `pc.direct_unreachable` não deve aparecer.
- **TURN adiado.** Um relé TURN só será considerado se o dono recusar uma VPN. Exigiria novo ADR: servidores ICE na web
  e no agente, credenciais curtas emitidas pela API e uma regra nova para pares de relé.

## Consequências

Não há servidor nem custo novo: só configuração e documentação. Quem estiver na tailnet com o token do dono e a
aprovação no PC pode abrir o canal; por isso a rede deve ter um só usuário. O Tailscale precisa ficar ativo
(modo sem supervisão) para o canal abrir com a tela bloqueada. O desbloqueio de longe e o acesso antes do logon seguem o
[ADR 0025](0025-acesso-antes-do-logon.md).

## Alternativas consideradas

- TURN hospedado ou próprio: dá caminho sem VPN, mas exige servidor, credenciais e uma nova regra de segurança.
- Abrir porta no roteador: expõe o PC à internet e não funciona atrás de CGNAT.
