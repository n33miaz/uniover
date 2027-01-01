"""Prints what a cleanup of this PC could free: `python -m uniover_agent.composition.pc_cleanup`.

It only reads, and nothing else starts it: no command of the phone reaches the scan yet.
"""

import argparse
import json

from uniover_agent.adapters.pc_cleanup_scan import (
    PcCleanupScan,
    user_local_folder,
    windows_recycle_bin,
)


def main() -> None:
    argparse.ArgumentParser(
        prog="pc_cleanup",
        description="Mostra quanto uma limpeza deste PC liberaria. Só lê: nada é apagado.",
    ).parse_args()
    report = PcCleanupScan(user_local_folder(), recycle_bin=windows_recycle_bin).scan()
    print(json.dumps(report.as_body(), indent=2))


if __name__ == "__main__":
    main()
