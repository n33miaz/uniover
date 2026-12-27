"""Vocabulário do canal direto: capacidades, escopos e tipos de mensagem do contrato.

Saiu de `direct.py` sem mudar o comportamento; `direct.py` expõe os mesmos nomes."""

from typing import Final

from uniover_agent.core.pc.absolute import ABS_POINTER_TYPE, TAP_TYPE

# Declarada no `agent.hello.v1`, e só depois de a API listá-la em `features`.
PC_RTC_CAPABILITY: Final = "pc.rtc.v1"
# O canal também leva as teclas e o texto da TV (escopo `tv` da oferta); só após a API listá-la.
TV_RTC_CAPABILITY: Final = "tv.rtc.v1"
# Ao reconectar, o agente conta à API o canal que ficou aberto; só após a API listá-la em
# `features`.
RECONCILE_CAPABILITY: Final = "pc.rtc.reconcile.v1"
SCOPE_PC: Final = "pc"
SCOPE_TV: Final = "tv"
SCOPE_SCREEN: Final = "screen"
PC_SCREEN_CAPABILITY: Final = "pc.screen.v1"
# The screen also answers with only the blocks that changed (`base` of `s.get`).
PC_SCREEN_BLOCKS_CAPABILITY: Final = "pc.screen.blocks.v1"
KNOWN_SCOPES: Final = frozenset({SCOPE_PC, SCOPE_TV})
OFFER_TYPE: Final = "pc.rtc.offer.v1"
CANDIDATE_TYPE: Final = "pc.rtc.candidate.v1"
CLOSE_TYPE: Final = "pc.rtc.close.v1"
# A tela aberta segue por mais um período, depois de a API conferir de novo a permissão.
EXTEND_TYPE: Final = "pc.rtc.extend.v1"
# A API confirma o canal que o agente declarou ao reconectar (resposta a `pc.rtc.reconcile.v1`).
RECONCILED_TYPE: Final = "pc.rtc.reconciled.v1"
# Os `pc.rtc.*` não entram na faixa do PC: a oferta espera a biblioteca carregar e não pode segurar
# o mouse da nuvem.
RTC_TYPES: Final = frozenset({OFFER_TYPE, CANDIDATE_TYPE, CLOSE_TYPE, EXTEND_TYPE, RECONCILED_TYPE})
# Sem resposta ao comando (a API os manda sem esperar): só a oferta e a extensão são respondidas.
RTC_SILENT_TYPES: Final = frozenset({CANDIDATE_TYPE, CLOSE_TYPE, RECONCILED_TYPE})

# O que o canal de entrada aceita. Energia e abrir favorito (com confirmação e trilha na API) só
# existem pela nuvem.
INPUT_TYPES: Final = frozenset(
    {
        "pc.click.v1",
        "pc.click.v2",
        "pc.key.v1",
        "pc.key.v2",
        "pc.text.v1",
        "pc.text.v2",
        "pc.text.v3",
        "pc.media.v1",
        # O zoom da pinça e o volume absoluto: a mesma validação, idade, taxa e fila das demais.
        "pc.pointer.zoom.v1",
        "pc.volume.v1",
    }
)
# O que o canal leva da TV (escopo `tv`): as teclas e o texto. Nunca o desligamento, abrir app nem
# limpeza: a API confere a permissão de cada um e grava a trilha, e só ela os manda.
TV_KEY_TYPES: Final = frozenset({"tv.key.v2", "tv.key.v3"})
TV_TEXT_TYPE: Final = "tv.text.v1"
TV_TYPES: Final = TV_KEY_TYPES | {TV_TEXT_TYPE}
# A tecla que o canal da TV recusa (desligar tem rota própria, permissão própria e trilha na API).
TV_BLOCKED_KEY: Final = "POWER"
# As mensagens v2 do canal de entrada: o `ready` as lista, e o app só as manda a quem as lista.
CHANNEL_V2_TYPES: Final = frozenset(
    {"pc.click.v2", "pc.text.v2", "pc.text.v3", "pc.pointer.zoom.v1", "pc.volume.v1"}
)
# O toque na tela do PC: o `ready` os lista só no agente que os sabe (com a tela ao vivo).
ABSOLUTE_TYPES: Final = frozenset({TAP_TYPE, ABS_POINTER_TYPE})
# Também no `ready`, sem serem comandos: a tela aberta espera o próximo canal depois de uma queda, e
# o agente entende o motivo da queda anterior (`drop`).
SCREEN_KEEP_CAPABILITY: Final = "pc.screen.keep.v1"
DROP_REPORT_CAPABILITY: Final = "pc.direct.drop.v1"
# O que, chegando pela nuvem, fecha o canal em uso: os comandos de entrada (clique, tecla, texto,
# mídia e segurar). O movimento do mouse NÃO está aqui: ele chega sem espera (a API responde antes
# de o agente o ler), então um movimento atrasado da nuvem é normal logo depois da troca de caminho,
# e é só somado.
CLOUD_INPUT_TYPES: Final = INPUT_TYPES
