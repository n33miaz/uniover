"""Registros do estado de digitação preso ao campo em foco (ver `text_edit`)."""

from dataclasses import dataclass

from uniover_agent.ports import TextFieldStatus


@dataclass(slots=True)
class _ErasePlan:
    """A limpeza do refazer: a faixa do texto do agente que ainda pode estar no campo.

    `floor` é o saldo da limpeza iniciado no mínimo seguro sem posse, ou no máximo com posse.
    Dele se desconta todo `DEL` que pode ter saído (à esquerda pode haver texto do dono).
    `ceiling` só desconta o que foi provado (um relato fresco do campo): é o máximo que ainda pode
    faltar, e com a posse é o que a retomada apaga (`DEL` a mais caem no campo vazio).

    `link` é a conexão em que os `DEL` descontados de `floor` seguem em ordem no socket: na mesma
    conexão, sem interrupção, a limpeza continua do `floor`. `None` depois de uma queda, de um
    cancelamento ou de uma reconexão: o desconto deixa de valer e a retomada segue a posse.
    """

    floor: int
    ceiling: int
    link: int | None


@dataclass(frozen=True, slots=True)
class _ImeSequence:
    """Contador de IME de um relato do campo, preso à conexão (`link`) em que ele chegou.

    O adaptador só repassa relatos do protocolo da conexão atual, e a abertura invalida o campo
    antes de o canal novo emitir os seus: um relato visto depois de uma reconexão é da conexão
    nova. Na mesma conexão o contador só cresce, então só o maior é fresco. Em outra conexão o
    contador pode ter recomeçado (menor) ou seguido (maior); o valor igual ao último visto não se
    distingue da repetição do relato de antes da queda e, na dúvida, não vale.
    """

    value: int
    link: int

    def admits(self, sequence: int | None, link: int) -> bool:
        if sequence is None:
            return False
        if link == self.link:
            return sequence > self.value
        return sequence != self.value


@dataclass(frozen=True, slots=True)
class _TextDoubt:
    expected: str
    floor: int
    ceiling: int


@dataclass(slots=True)
class _BufferedIme:
    """Envio sem eco do valor inteiro, preso ao campo e à sessão em que saiu."""

    counter: int | None
    expected: str
    lost: bool = False
    report: TextFieldStatus | None = None
