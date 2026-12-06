"""Estado do toque e do arrasto sobre a imagem da tela do PC (`pc.tap.v1`).

O arrasto só começa depois de o `DOWN` do toque EXECUTAR (o canal do ponteiro não é ordenado e a
posição pode passar na frente dele); só então as posições absolutas movem o ponteiro. `taps` conta
os toques aceitos: a resposta de um `DOWN` que chega depois de outro toque (o `UP`) não reabre o
arrasto. `button` é o botão do último `DOWN` aceito, o único que o agente solta quando a tela para
no meio do arrasto.
"""

from dataclasses import dataclass
from typing import Any


@dataclass
class TouchState:
    held: bool = False
    button: str = ""
    taps: int = 0

    def register(self, body: dict[str, Any]) -> int | None:
        """Conta o toque aceito (qualquer toque novo encerra o arrasto anterior). Para `DOWN`,
        devolve o número do toque, que `pressed` confere quando o `DOWN` executar."""
        self.held = False
        self.taps += 1
        if body.get("action") != "DOWN":
            return None
        self.button = str(body["button"])
        return self.taps

    def is_current(self, turn: int, *, closed: bool) -> bool:
        """Falso se há outro toque depois dele na faixa, ou se o canal fechou (e soltou tudo)."""
        return self.taps == turn and not closed

    def release_body(self) -> dict[str, str]:
        """O `UP` só do botão que o `DOWN` do toque apertou."""
        return {"button": self.button, "action": "UP"}
