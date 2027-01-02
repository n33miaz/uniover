"""Secure desktop core: input desktop tracking and Windows failures."""

import pytest

from uniover_agent.core.pc.secure_desktop import DesktopTracker

# --- troca de desktop -------------------------------------------------------------------------


class FakeDesktopApi:
    def __init__(self) -> None:
        self.input = "Default"
        self.next_handle = 10
        self.thread: int | None = None
        self.open: set[int] = set()
        self.names: dict[int, str] = {}
        self.refuse_set = False

    def open_input(self) -> int | None:
        if self.input == "":
            return None
        self.next_handle += 1
        self.open.add(self.next_handle)
        self.names[self.next_handle] = self.input
        return self.next_handle

    def name(self, handle: int) -> str | None:
        return self.names.get(handle)

    def set_thread(self, handle: int) -> bool:
        if self.refuse_set:
            return False
        self.thread = handle
        return True

    def close(self, handle: int) -> None:
        self.open.discard(handle)


def test_tracker_switches_when_input_desktop_changes_and_closes_old_handles() -> None:
    api = FakeDesktopApi()
    tracker = DesktopTracker(api)
    assert tracker.follow() == "Default"
    first = api.thread
    assert tracker.follow() == "Default"
    assert api.thread == first
    assert api.open == {first}
    api.input = "Winlogon"
    assert tracker.follow() == "Winlogon"
    assert api.thread != first
    assert api.open == {api.thread}
    assert tracker.switches == 2
    tracker.release()
    assert api.open == set()


def test_tracker_inaccessible_or_refused_desktop() -> None:
    api = FakeDesktopApi()
    tracker = DesktopTracker(api)
    api.input = ""
    assert tracker.follow() is None
    api.input = "Winlogon"
    api.refuse_set = True
    assert tracker.follow() is None
    assert api.open == set()


# --- supervisor -------------------------------------------------------------------------------


class UnnamedDict(dict[int, str]):
    """`GetUserObjectInformation` falha: o identificador abre, mas o nome não vem."""

    def __setitem__(self, key: int, value: str) -> None:
        pass


def test_tracker_unnamed_desktop_is_closed_and_inaccessible() -> None:
    api = FakeDesktopApi()
    api.names = UnnamedDict()
    assert DesktopTracker(api).follow() is None
    assert api.open == set()
    assert api.thread is None


# --- troca de desktop: falhas do Windows ------------------------------------------------------


class FailingDesktopApi(FakeDesktopApi):
    def __init__(self) -> None:
        super().__init__()
        self.fail: set[str] = set()
        self.fixed_name: str | None = None
        self.closes: list[int] = []

    def name(self, handle: int) -> str | None:
        if "name" in self.fail:
            raise OSError("GetUserObjectInformation")
        return self.fixed_name if self.fixed_name is not None else super().name(handle)

    def set_thread(self, handle: int) -> bool:
        if "set_thread" in self.fail:
            raise OSError("SetThreadDesktop")
        return super().set_thread(handle)

    def close(self, handle: int) -> None:
        self.closes.append(handle)
        if "close" in self.fail:
            raise OSError("CloseDesktop")
        super().close(handle)


def test_tracker_empty_desktop_name_is_closed_and_inaccessible() -> None:
    api = FailingDesktopApi()
    api.fixed_name = ""
    tracker = DesktopTracker(api)
    assert tracker.follow() is None
    assert api.open == set()
    assert api.thread is None
    assert tracker.switches == 0


@pytest.mark.parametrize("call", ["name", "set_thread"])
def test_tracker_closes_new_handle_when_windows_call_raises(call: str) -> None:
    api = FailingDesktopApi()
    tracker = DesktopTracker(api)
    assert tracker.follow() == "Default"
    first = api.thread
    api.input = "Winlogon"
    api.fail = {call}
    with pytest.raises(OSError, match=r"GetUserObjectInformation|SetThreadDesktop"):
        tracker.follow()
    assert api.open == {first}
    assert api.thread == first
    api.fail = set()
    assert tracker.follow() == "Winlogon"
    assert api.open == {api.thread}
    assert tracker.switches == 2


def test_tracker_state_follows_thread_when_closing_old_handle_raises() -> None:
    api = FailingDesktopApi()
    tracker = DesktopTracker(api)
    assert tracker.follow() == "Default"
    first = api.thread
    api.input = "Winlogon"
    api.fail = {"close"}
    with pytest.raises(OSError, match="CloseDesktop"):
        tracker.follow()
    second = api.thread
    assert second != first
    api.fail = set()
    assert tracker.follow() == "Winlogon"
    assert api.thread == second
    assert tracker.switches == 2
    tracker.release()
    assert second not in api.open


def test_tracker_release_never_closes_twice() -> None:
    api = FailingDesktopApi()
    tracker = DesktopTracker(api)
    tracker.follow()
    handle = api.thread
    assert handle is not None
    api.fail = {"close"}
    with pytest.raises(OSError, match="CloseDesktop"):
        tracker.release()
    api.fail = set()
    tracker.release()
    assert api.closes.count(handle) == 1
