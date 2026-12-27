"""O reparo do app de TV ao vivo da TCL, sem o resto do TV Livre."""

import pytest

from tests.support_livre import FakeAndroid
from uniover_agent.core.tv.livre_protection import TCL_TV_PACKAGE
from uniover_agent.core.tv.livre_tcl import ensure_tcl_tv_package
from uniover_agent.ports import AdbTimeout
from uniover_agent.ports.tv_livre import ShellResult

RESTORE = f"cmd package install-existing {TCL_TV_PACKAGE}"


class ScriptedTv(FakeAndroid):
    """A TV do dublê, com a resposta de um comando trocada por outra ou por uma falha."""

    def __init__(self, command: str = "", answer: ShellResult | Exception | None = None) -> None:
        super().__init__()
        self.manufacturer = self.brand = "TCL"
        self.tcl_tv_installed = False
        self._scripted_command = command
        self._scripted_answer = answer

    async def shell(self, command: str) -> ShellResult:
        if self._scripted_answer is None or command != self._scripted_command:
            return await super().shell(command)
        self.log.append(command)
        if isinstance(self._scripted_answer, Exception):
            raise self._scripted_answer
        return self._scripted_answer


async def test_another_brand_is_left_alone() -> None:
    tv = ScriptedTv()
    tv.manufacturer, tv.brand = "Google", "google"

    assert await ensure_tcl_tv_package(tv) is None
    assert tv.log == ["getprop ro.product.manufacturer", "getprop ro.product.brand"]


async def test_a_present_package_gives_no_notice() -> None:
    tv = ScriptedTv()
    tv.tcl_tv_installed = True

    assert await ensure_tcl_tv_package(tv) is None
    assert RESTORE not in tv.log


@pytest.mark.parametrize(("manufacturer", "brand"), [("TCL", "Other"), ("Other", "tcl")])
async def test_either_property_identifies_the_brand_and_the_package_returns(
    manufacturer: str, brand: str
) -> None:
    tv = ScriptedTv()
    tv.manufacturer, tv.brand = manufacturer, brand

    notice = await ensure_tcl_tv_package(tv)

    assert notice is not None
    assert notice.is_failure is False
    assert TCL_TV_PACKAGE in notice.text
    assert tv.tcl_tv_installed is True


@pytest.mark.parametrize(
    "answer",
    [ShellResult(False, ""), ShellResult(True, "Failure"), AdbTimeout("timeout"), OSError("down")],
)
async def test_a_failed_restore_becomes_a_failure_notice(answer: ShellResult | Exception) -> None:
    tv = ScriptedTv(RESTORE, answer)

    notice = await ensure_tcl_tv_package(tv)

    assert notice is not None
    assert notice.is_failure is True
    assert TCL_TV_PACKAGE in notice.text
