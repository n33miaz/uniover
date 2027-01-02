"""Abertura de programas e leitura dos favoritos."""

from uniover_agent.core import Command, ResultStatus
from uniover_agent.core.pc import (
    UNKNOWN_APP,
    parse_favorites,
    pc_app_launch_handler,
    slugify,
)

from .support_pc_handlers import APPS, build, run


async def test_launch_only_opens_what_the_pc_listed() -> None:
    handlers, _, _, launcher = build()
    assert await run(handlers["pc.app.launch.v1"], {"appId": "notas"}) is ResultStatus.OK
    assert launcher.opened == ["notepad"]
    result = await pc_app_launch_handler(launcher, APPS)(
        Command("2", "pc.app.launch.v1", {"appId": "cmd"})
    )
    assert (result.status, result.code) == (ResultStatus.REJECTED, UNKNOWN_APP)
    assert launcher.opened == ["notepad"]


def test_favorites_are_parsed_with_stable_unique_ids() -> None:
    apps = parse_favorites(
        [
            "Navegador Web=C:\\Programas\\nav.exe",
            "Navegador  Web = https://exemplo.test",
            "Música=spotify:",
            "sem-igual",
            "=vazio",
            "SemDestino=",
        ]
    )
    assert [(app.id, app.label) for app in apps] == [
        ("navegador-web", "Navegador Web"),
        ("navegador-web-2", "Navegador  Web"),
        ("musica", "Música"),
    ]
    assert apps[0].target == "C:\\Programas\\nav.exe"
    assert apps[1].target == "https://exemplo.test"


def test_favorites_stop_at_the_contract_limit() -> None:
    assert len(parse_favorites([f"App {n}=x" for n in range(40)])) == 24


def test_slugify() -> None:
    assert slugify("Ação & Reação!") == "acao-reacao"
    assert slugify("???") == "app"
    assert len(slugify("a" * 100)) == 40
