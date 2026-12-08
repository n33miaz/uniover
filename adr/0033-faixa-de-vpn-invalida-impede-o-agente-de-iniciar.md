# 0033. Faixa de VPN inválida impede o agente de iniciar

- **Status:** Aceito
- **Data:** 06/12/2026

## Contexto

O [ADR 0023](0023-faixa-vpn-no-canal-direto-do-pc.md) definiu que `pc_direct_extra_ranges` aceita só CIDR
estrito de casa ou CGNAT em IPv4 (nunca mais amplo que `/10`) ou ULA em IPv6, e que uma faixa recusada era
ignorada com um aviso, mantendo as válidas. Esse comportamento deixa um erro de digitação passar sem que o
dono perceba: o canal direto fica sem a faixa esperada e a causa só aparece num registro.

## Decisão

- Esta decisão substitui apenas o tratamento da faixa recusada descrito no ADR 0023. O restante dele
  (opt-in, vazio por padrão, formatos aceitos, escopo mínimo, decisão no agente) segue valendo.
- Uma faixa recusada em `pc_direct_extra_ranges` (ou `UNIOVER_PC_DIRECT_EXTRA_RANGES`) impede o agente de
  iniciar, mesmo ao lado de faixas válidas. Nenhuma faixa parcial é aplicada.
- O erro cita só o nome do campo, nunca o valor configurado.

## Consequências

- Configuração errada falha cedo e de forma visível, em vez de reduzir em silêncio o alcance do canal.
- Quem já tinha uma faixa inválida na lista precisa corrigi-la antes de atualizar o agente.
