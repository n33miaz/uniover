"""Os nomes que `uniover_agent.core` oferece: o conjunto, as recusas e a carga só quando pedido."""

import subprocess
import sys
from types import ModuleType

import pytest

from uniover_agent import core
from uniover_agent.core import exports


def _fresh(code: str) -> None:
    """Roda `code` num interpretador novo, onde nada do pacote foi carregado ainda."""
    done = subprocess.run(  # noqa: S603 - o próprio Python, com código escrito aqui
        [sys.executable, "-c", f"import sys\n{code}"], capture_output=True, text=True, check=False
    )
    assert done.returncode == 0, done.stderr


def test_offered_names_are_listed_once() -> None:
    assert len(exports.__all__) == len(set(exports.__all__))


def test_every_listed_name_is_the_same_object_through_the_package() -> None:
    for name in exports.__all__:
        assert getattr(core, name) is getattr(exports, name), name


def test_every_public_name_it_brings_in_is_listed() -> None:
    brought = {
        name
        for name, value in vars(exports).items()
        if not name.startswith("_") and not isinstance(value, ModuleType)
    }
    assert brought == set(exports.__all__)


def test_star_import_gives_exactly_the_listed_names() -> None:
    _fresh(
        "from uniover_agent.core.exports import *\n"
        "got = {n for n in globals() if not n.startswith('__')} - {'sys'}\n"
        "assert got == set(sys.modules['uniover_agent.core.exports'].__all__)\n"
    )


@pytest.mark.parametrize("name", ["NotOffered", "redact_Line", ""])
def test_an_unknown_name_is_refused(name: str) -> None:
    with pytest.raises(AttributeError):
        getattr(core, name)


def test_an_unknown_name_cannot_be_imported_from_the_package() -> None:
    _fresh(
        "try:\n"
        "    from uniover_agent.core import NotOffered\n"
        "except ImportError:\n"
        "    pass\n"
        "else:\n"
        "    raise AssertionError('imported')\n"
    )


def test_importing_the_package_or_a_submodule_does_not_load_the_names() -> None:
    _fresh(
        "import uniover_agent.core.redaction\n"
        "assert 'uniover_agent.core.exports' not in sys.modules\n"
    )


def test_a_private_name_is_refused_without_loading_the_names() -> None:
    _fresh(
        "from uniover_agent import core\n"
        "assert not hasattr(core, '_private')\n"
        "assert 'uniover_agent.core.exports' not in sys.modules\n"
    )


def test_a_submodule_not_yet_imported_is_not_handed_out_as_a_name() -> None:
    _fresh(
        "from uniover_agent import core\n"
        "assert not hasattr(core, 'redaction')\n"
        "assert 'uniover_agent.core.exports' not in sys.modules\n"
    )


def test_the_first_name_asked_for_loads_the_names() -> None:
    _fresh(
        "from uniover_agent import core\n"
        "assert 'uniover_agent.core.exports' not in sys.modules\n"
        "redact = core.redact\n"
        "assert redact is sys.modules['uniover_agent.core.exports'].redact\n"
    )
