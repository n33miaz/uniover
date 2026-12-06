# 0023. Faixa de VPN (CGNAT) opcional no canal direto do PC

- **Status:** Aceito (seleção dos candidatos locais atualizada pelo [ADR 0028](0028-candidatos-lan-e-vpn-na-resposta-do-pc.md))
- **Data:** 03/12/2026

## Contexto

O canal direto do PC (controle e tela por WebRTC, sem passar pela nuvem) foi desenhado para o celular e o PC
na mesma rede. Por isso o agente só aceita endereços da rede local: IPv4 privado (RFC1918), enlace local e
IPv6 ULA. Isso vale em dois pontos: os candidatos ICE da oferta (e os tardios que a API repassa) e o endereço
do par que de fato conectou. Nome (inclusive `.local`), endereço público, CGNAT, loopback e `::ffff:` são
recusados, e o agente não oferece endereços de interfaces de VPN, WSL, Hyper-V ou Docker.

Uma VPN roteada entre celular e PC (por exemplo Tailscale, que usa o CGNAT `100.64.0.0/10`) dá ao dono acesso
fora de casa, mas seus endereços não passam nessa regra. Aceitar essa faixa muda o limite de segurança do
canal: o par deixa de ser alguém "na mesma rede física" e passa a ser qualquer ponto da VPN. Até aqui a
decisão só estava descrita no README do agente.

A API não pode decidir por rede: atrás da borda (Render e Cloudflare) ela só vê o IP público de quem chega, e
cabeçalho encaminhado não é prova de rede. Quem confere o endereço do par é o agente.

## Decisão

- **Opt-in por configuração, vazio por padrão.** `pc_direct_extra_ranges` no `agent.toml` (ou
  `UNIOVER_PC_DIRECT_EXTRA_RANGES`) lista faixas CIDR que o canal direto do PC aceita além da rede local. Sem
  isso, nada muda: o CGNAT segue recusado.
- **Validação estrita na leitura** (`parse_extra_range`). Só entra CIDR estrito de casa ou CGNAT em IPv4, nunca
  mais amplo que o `/10` do CGNAT, ou ULA em IPv6. São recusados valor inválido, faixa pública, `0.0.0.0/0`,
  `::/0` e IPv6 fora de ULA. Uma faixa recusada impede o agente de iniciar, mesmo ao lado de faixas válidas,
  e o erro cita só o nome do campo, sem o valor (atualizado em 06/12/2026; antes a faixa recusada era ignorada
  com um aviso e as válidas seguiam valendo).
- **Escopo mínimo.** A faixa vale só no canal direto do PC: candidatos da oferta, candidatos tardios, canal de
  controle e checagem do par ICE no processo da tela (que recebe as faixas já validadas na mensagem de início).
  Não alarga a descoberta da TV, a varredura, o Wake-on-LAN nem o que o agente oferece (interfaces de VPN
  seguem de fora da oferta).
- **A decisão fica no agente.** A API não filtra por rede; um teste de integração garante que uma lista de
  faixas esquecida na configuração do servidor não recusa a tela.
- **Nada mais é afrouxado.** Permissão do módulo, aprovação por aparelho no PC, indicador local de
  visualização e botão de parar continuam obrigatórios. Não entram STUN nem TURN; a nuvem segue como reserva.

## Consequências

- Quem liga a faixa aceita que qualquer par da VPN com o token do dono e a aprovação no PC pode abrir o canal.
  O limite de segurança passa a depender do controle de acesso da própria VPN.
- Uma VPN que use faixa privada (por exemplo `10.8.0.0/24`) já passava como rede local, sem configuração:
  a regra olha a faixa do endereço, não o tipo de rede. A configuração só é necessária para o CGNAT.
- A configuração sozinha não entrega o acesso de fora de casa: faltam VPN roteável, candidatos ICE
  utilizáveis dos dois lados e UDP liberado no firewall. Dados móveis sem VPN exigem travessia de NAT ou
  retransmissão, fora deste recorte.
- Ampliar o teto (faixa pública, `/0`, outro IPv6) ou aplicar a faixa a outra rotina de rede exige ADR novo.

## Alternativas consideradas

- **Aceitar o CGNAT por padrão:** o CGNAT também é a faixa de redes de operadora; aceitá-lo sem pedido do dono
  ampliaria a superfície para todos os PCs.
- **Aceitar qualquer endereço quando a sessão já está autenticada:** a autenticação não prova a origem do
  pacote UDP; o agente enviaria mídia para onde a oferta mandasse.
- **API decidir pela rede do cliente:** atrás da borda ela só vê o IP público, então a decisão seria
  falsa ou dependeria de cabeçalho forjável.
- **Relay TURN para acesso externo:** introduz terceiro e custo; fica para decisão própria.
