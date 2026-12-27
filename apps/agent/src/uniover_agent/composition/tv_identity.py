"""Grava no `agent.toml` a identidade que a TV informa."""

import logging

from uniover_agent.adapters.local_config import ConfigValue, update_config
from uniover_agent.config import config_path
from uniover_agent.core import TvIdentity, TvKnown

_log = logging.getLogger("uniover_agent")


def remember_tv_identity(known: TvKnown, identity: TvIdentity) -> None:
    """Grava o `duid` e o MAC da TV no `agent.toml` na primeira vez que ela se identifica.

    Assim reencontrar a TV nunca depende do IP antigo, nem de ter rodado o `tv-find`.
    """
    if not known.learn(identity):
        return
    values: dict[str, ConfigValue] = {}
    if known.hint is not None:
        values["tv_id_hint"] = known.hint
    if known.mac is not None:
        values["tv_mac"] = known.mac
    try:
        update_config(config_path(), values)
    except OSError as exc:
        _log.warning("não consegui gravar a identidade da TV (%s)", type(exc).__name__)
    else:
        _log.info("identidade da TV guardada para reencontrá-la se o endereço mudar")
