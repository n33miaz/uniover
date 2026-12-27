"""Estado da digitação preso ao campo em foco e os limites do seu ciclo de vida."""

from dataclasses import dataclass, field

from uniover_agent.core.tv.text_edit_records import (
    _BufferedIme,
    _ErasePlan,
    _ImeSequence,
    _TextDoubt,
)
from uniover_agent.ports import TextFieldStatus


@dataclass(slots=True)
class _FieldState:
    """Todo estado preso ao campo em foco, com um único dono e um método por limite do ciclo.

    Princípio: na dúvida sobra texto, nunca se apaga o do dono. Por isso cada limite descarta o
    que deixou de ser confiável e **mantém de propósito** o que ainda protege o texto do dono:

    * `end_session` (nova sessão com a TV): o contador, o relato pendente e o eco eram da sessão
      antiga. Mantém a base (`last`, `last_at`), a dúvida e a faixa de limpeza: o refazer retoma.
    * `end_focus` (outro app em foco, depois de `end_session`): tudo o que é do campo antigo,
      inclusive a dúvida e a sequência de relatos. Só mantém a base se nada estava em recuperação
      (a pausa de `field_idle_seconds` decide, como sem relato da TV).
    * `end_edit_focus` (o foco mudou no meio da edição): base, eco, posse, envio sem eco e dúvida
      eram do foco antigo. Mantém o relato pendente: ele é o campo novo e vira a próxima base.
    * `end_base` (o texto novo não continua o digitado): a base e a posse; a pausa e a dúvida
      já foram decididas antes.
    * `end_buffered_field` (relato de outro campo no lugar do envio sem eco): só o que ancorava a
      base ao campo anterior.
    """

    # O que o agente acredita ter no campo, quando isso foi confirmado e se o agente é o dono.
    last: str = ""
    last_at: float | None = None
    owns_field: bool = False
    # Contador do campo informado pela TV (`None`: nenhum relato desta sessão).
    field_counter: int | None = None
    # Último eco do campo (mesmo contador) que chegou com uma edição nossa em andamento.
    echo: TextFieldStatus | None = None
    # Envio sem eco do valor inteiro, preso ao campo e à sessão em que saiu.
    buffered_ime: _BufferedIme | None = None
    # Valor esperado pelo eco, mínimo seguro e máximo possível depois da edição incerta.
    uncertain: _TextDoubt | None = None
    # Contador do campo em que a dúvida nasceu (`None`: a TV não informou o campo). Outro campo
    # descarta a dúvida: o refazer nunca apaga o texto de um campo que o agente não editou.
    doubt_counter: int | None = None
    # A posse no instante em que a dúvida nasceu: o refazer dela a herda.
    doubt_owns_field: bool = False
    # A limpeza do refazer em curso ou interrompida (ver `_ErasePlan`): o único registro do
    # quanto ainda apagar, carregado da limpeza para a redigitação e para a retomada.
    erase: _ErasePlan | None = None
    # Relato do campo da dúvida chegado depois da interrupção: o retrato fresco que a retomada
    # confere (ver `_resume_erase`).
    erase_report: TextFieldStatus | None = None
    # Maior sequência observada do campo e o limiar da limpeza interrompida (o valor na
    # interrupção, que avança a cada relato aceito para a retomada), cada uma com a conexão em que
    # chegou: o contador de IME pode recomeçar na reconexão (ver `_ImeSequence`).
    field_sequence: tuple[int, _ImeSequence] | None = None
    erase_sequence: _ImeSequence | None = None
    # Relato de outro campo chegado no meio de uma edição: entra quando ela termina.
    pending_field: TextFieldStatus | None = None
    # Relatos descartados por sessões novas no meio da edição: não semeiam base nenhuma (são da
    # sessão antiga), mas seguem provando que o foco do plano em curso mudou. Todos ficam: um
    # relato posterior do mesmo campo do plano não apaga a prova de uma troca anterior.
    dropped_fields: list[TextFieldStatus] = field(default_factory=list)

    def clear_doubt(self) -> None:
        self.uncertain = None
        self.doubt_counter = None
        self.doubt_owns_field = False
        self.reset_erase()

    def reset_erase(self) -> None:
        self.erase = None
        self.erase_report = None
        self.erase_sequence = None

    def end_session(self) -> None:
        self.field_counter = None
        if self.pending_field is not None:
            # A TV pode não repetir o relato na sessão nova: a troca de foco não pode sumir junto.
            self.dropped_fields.append(self.pending_field)
        self.pending_field = None
        self.echo = None
        self.owns_field = False
        self.erase_report = None  # de antes da sessão nova: não é mais fresco
        # Mantém as sequências: presas à conexão em que chegaram, elas ainda recusam a repetição
        # do último relato de antes da queda, e o limiar da limpeza interrompida sai delas.

    def end_focus(self, *, recovering: bool) -> None:
        if recovering:
            # A base do refazer também era do app anterior.
            self.last = ""
            self.last_at = None
        self.field_sequence = None
        self.buffered_ime = None
        self.clear_doubt()

    def end_edit_focus(self) -> None:
        self.last = ""
        self.last_at = None
        self.field_counter = None
        self.echo = None
        self.owns_field = False
        self.buffered_ime = None
        self.clear_doubt()

    def end_base(self) -> None:
        self.last = ""
        self.owns_field = False
        self.buffered_ime = None

    def end_buffered_field(self) -> None:
        self.buffered_ime = None
        self.last_at = None  # o valor informado do campo novo vai semear o próximo diff
        self.field_counter = None
