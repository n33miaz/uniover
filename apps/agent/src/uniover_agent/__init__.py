"""Agente local do UniOver."""

import os
import time

# A primeira linha do pacote: o que veio antes é do Windows, do `uv` e do Python.
CODE_AT = time.time()

if os.environ.get("UNIOVER_START_FILES"):
    from uniover_agent import start_ahead

    start_ahead.begin()
