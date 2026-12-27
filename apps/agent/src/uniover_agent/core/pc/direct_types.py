"""Tipos de dados do canal direto: contagens, pedido de reconciliação, prazos e recusa.

Saíram de `direct.py` sem mudar o comportamento; `direct.py` os usa como antes."""

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class TvCounts:
    """Quantas teclas e textos da TV um canal levou (a soma que vai à trilha da TV na API)."""

    keys: int
    texts: int


@dataclass(frozen=True, slots=True)
class ReconcileClaim:
    """O canal que o agente segura, como vai à API em `pc.rtc.reconcile.v1`: só o id e o bilhete
    que a API assinou na oferta. Quem abriu, a sessão de login, os escopos e a TV estão no bilhete,
    que o agente não interpreta."""

    session_id: str
    ticket: str


@dataclass(frozen=True, slots=True)
class DirectSettings:
    """Prazos e tetos do canal direto (configuráveis em `agent.toml`)."""

    connect_timeout_seconds: float = 15.0
    idle_seconds: float = 20.0
    # Teto da vida de um canal, qualquer que seja o pedido da API (a vida do token de acesso).
    max_lifetime_seconds: float = 900.0
    accept_timeout_seconds: float = 12.0
    max_input_per_second: int = 40
    max_pointer_per_second: int = 240
    # Soltar (`UP`) tem balde próprio e largo: nunca disputa vaga com os apertos.
    max_release_per_second: int = 200
    # O mesmo orçamento da nuvem: umas 100 teclas por segundo em média, contando cada repetição e
    # cada apagado, num balde que comporta um rajada (o pedido mais pesado do contrato, 201 apertos,
    # cabe sempre: ver `MAX_PRESSES_PER_REQUEST`).
    max_presses_per_second: int = 100
    max_press_burst: int = 250
    max_text_chars_per_second: int = 600
    # As teclas e o texto da TV: o teto da cloud é o limite de comandos da API; aqui um dedo
    # apertando e segurando a seta (com `START_LONG` e `END_LONG`) nunca chega perto.
    max_tv_per_second: int = 30
    tick_seconds: float = 0.5
    # Quanto o canal sobrevive à queda da conexão com a API: ele não depende da nuvem para andar,
    # mas sem a API (que o fecha na revogação) não vale ficar aberto sem prazo.
    api_grace_seconds: float = 30.0
    # Depois de reconectar, quanto a API tem para reconhecer o canal que o agente declarou
    # (`pc.rtc.reconcile.v1`); sem a confirmação o canal fecha.
    reconcile_seconds: float = 10.0
    # How long an open screen lasts after a reconnect without an extension from the API. The app
    # asks for one every 45 s; a shorter limit would end a healthy screen.
    screen_reconfirm_seconds: float = 60.0
    # Quanto depois do fim de uma sessão de tela a seguinte, do mesmo canal e aparelho, ainda é a
    # renovação da mesma visualização (e herda o pedido de parar feito no ícone da bandeja). Cobre
    # a troca que o app faz sozinho (a coleta de candidatos e a ida e volta pela API). Depois do
    # primeiro aviso de parada entregue, o prazo conta desse aviso e não se estende mais.
    screen_renewal_seconds: float = 15.0
    # Quanto a tela aberta espera o próximo canal de controle do mesmo aparelho depois de uma queda
    # sem ordem de fim; zero a encerra junto com o canal.
    screen_keep_seconds: float = 20.0


class DirectRefused(Exception):  # noqa: N818 - o nome diz o que aconteceu
    """A oferta não pôde ser atendida; `code` é o código estável devolvido à API.

    `reason` é o código fixo da causa, que só vai ao registro daqui (várias causas respondem à API
    com o mesmo `code`); sem um próprio, é o `code`."""

    def __init__(self, code: str, reason: str | None = None) -> None:
        super().__init__(code)
        self.code = code
        self.reason = reason or code
