"""Padrões de ajuste da sessão da TV: esperas, limites de tentativa e janelas de confirmação.

Valores puros, sem estado: `session` os importa e os reexporta para que a superfície pública do
módulo não mude. `Settings` cobre alguns deles quando a TV real pedir números diferentes."""

from dataclasses import dataclass
from typing import Final

DEFAULT_HIBERNATE_SECONDS: Final = 300.0
# Espera entre as tentativas de abrir a sessão (1, 2 e 4 s) e depois desiste: sem laço infinito.
DEFAULT_BACKOFF: Final = (1.0, 2.0, 4.0)
# Espera entre as tentativas enquanto a TV está offline: cresce até o teto e zera quando ela volta.
DEFAULT_RETRY_STEPS: Final = (5.0, 10.0, 20.0, 40.0, 60.0)
DEFAULT_JITTER: Final = 0.2
# Quem está esperando a TV (uma tecla) pode furar a espera, mas não antes deste mínimo.
COMMAND_RETRY_FLOOR_SECONDS: Final = 5.0
# Tecla cujo envio caiu já dentro do pedido (a TV pode tê-la recebido): reenviada, salvo quando o
# driver pede o contrário (`retry_uncertain_keys=False`, o Roku).
KEY_RETRY_UNCERTAIN: Final = True
OFFLINE_SUMMARY_SECONDS: Final = 600.0
# Tempo para o volume assentar na TV antes de lê-lo (teclas em sequência viram uma leitura só).
VOLUME_SETTLE_SECONDS: Final = 0.8
VOLUME_KEYS: Final = frozenset({"VOLUME_UP", "VOLUME_DOWN", "MUTE"})
# De quanto em quanto tempo o vigia de inatividade confere; a hibernação atrasa no máximo isso.
DEFAULT_POLL_SECONDS: Final = 5.0
POWER_KEY: Final = "POWER"
# Modo Dormir aberto sem prazo: a saída pelo controle físico para a tela inicial do mesmo pacote
# (ou a TV desligada no botão) não chega ao agente com o controle hibernando. Sem prova de que a
# tela continua aberta, a marca vale no máximo isto.
SLEEP_SCREEN_UNBOUNDED_SECONDS: Final = 15 * 60.0
# `POWER` é um interruptor: a primeira tecla desliga a TV e a segunda a liga de volta. Um segundo
# pedido logo depois do primeiro (toque duplo, o dono repetindo depois de um erro de tempo esgotado
# enquanto o agente ainda abria a sessão) quase sempre é repetição, e enviá-lo desfaria o
# desligamento. Passado esse tempo é um pedido novo e vale como qualquer outro.
POWER_REPEAT_SECONDS: Final = 10.0
# Desligar com leitura: limites de quanto esperar a leitura de energia e a confirmação depois da
# tecla (sem confirmação a tecla não é repetida, e o pedido termina como incerto). São ajustáveis
# em `Settings` até serem medidos na TV real.
DEFAULT_POWER_OFF_READ_TIMEOUT_SECONDS: Final = 2.0
DEFAULT_POWER_OFF_CONFIRMATION_TIMEOUT_SECONDS: Final = 5.0
# De quanto em quanto tempo se olha o estado enquanto se espera (relógio injetado, então testável).
POWER_OFF_POLL_SECONDS: Final = 0.25
# A TV que volta à rede pelo Wake-on-LAN pode se dizer desligada enquanto sobe: a tecla só sai se
# ela seguir desligada por este tempo, com uma leitura nova a cada intervalo.
DEFAULT_POWER_ON_SETTLE_SECONDS: Final = 5.0
# Ligar: quanto se espera o primeiro sinal da TV (rede ou energia) antes de mandar o pacote. Uma TV
# ligada que demore mais recebe um pacote que não faz nada nela.
POWER_ON_FIRST_ANSWER_SECONDS: Final = 0.4
# Quando a leitura é uma consulta de rede (Samsung), olha mais devagar para não martelar a TV.
POWER_OFF_READER_POLL_SECONDS: Final = 1.0
# A sessão caiu logo depois da tecla: a TV só conta como desligada se a rede também não a atende.
POWER_OFF_GONE_CHECKS: Final = 2
POWER_OFF_GONE_PAUSE_SECONDS: Final = 1.0
# Recusa de certificado só vale como "não pareada" depois de se repetir, com este intervalo mínimo.
DEFAULT_CERTIFICATE_REFUSALS_NEEDED: Final = 3
DEFAULT_CERTIFICATE_REFUSAL_GAP_SECONDS: Final = 30.0
DEFAULT_WARM_TIMEOUT_SECONDS: Final = 20.0
DEFAULT_DISCONNECT_TIMEOUT_SECONDS: Final = 5.0


@dataclass(frozen=True, slots=True)
class PowerPace:
    """O ritmo de ligar, desligar e acreditar no que a TV diz; cada valor vem de `Settings`."""

    # A TV que se diz desligada: quanto a sessão tem para abrir antes de o pacote sair.
    open_before_packet_seconds: float = 1.0
    # De quanto em quanto tempo se lê a energia: antes da tecla, depois do pacote...
    settle_poll_seconds: float = 0.5
    # ... e depois da tecla.
    confirm_poll_seconds: float = 0.5
    # Leituras seguidas sem resposta até a TV contar como fora da rede.
    silent_reads: int = 1
