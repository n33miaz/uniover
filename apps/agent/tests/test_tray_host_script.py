"""Text contract of `tray-host.ps1`."""

from uniover_agent.adapters import tray_host

from .support_tray_host import host_clock  # noqa: F401 - autouse fixture


def test_the_host_script_is_ascii_only_and_picks_the_dot_color_by_state_code() -> None:
    # O Windows PowerShell 5.1 le o arquivo na pagina de codigo ANSI: um literal acentuado (como o
    # "Sem conexão" do estado) viraria outro texto e o ramo nunca casaria.
    script = tray_host.host_script().read_bytes()
    assert all(byte < 0x80 for byte in script), "tray-host.ps1 deve ser ASCII puro"
    text = script.decode("ascii")
    for code in ("connected", "reconnecting", "error", "updating", "viewing"):
        assert f"{code} = '#" in text
    assert "$dot = $dotColors[$script:stateCode]" in text
    assert "StartsWith(" not in text
    assert "$script:stateCode = [string]$view.code" in text


def test_the_host_script_binds_the_stop_to_the_viewing_the_menu_showed() -> None:
    script = tray_host.host_script().read_text(encoding="ascii")

    # Escondido até haver alguém vendo; o identificador é o de quando o menu abriu.
    assert "$item.Available = $false" in script
    assert "$script:stopItem.Available = [bool]$script:viewing" in script
    assert "$menu.add_Opening({ $script:menuViewing = $script:viewing; Place-Menu })" in script
    assert "$command += ' ' + $script:menuViewing" in script


def test_the_host_script_confirms_only_after_the_icon_took_the_state() -> None:
    script = tray_host.host_script().read_text(encoding="ascii")

    cleared = script.index("$script:lastState = ''\n            $view")
    icon = script.index("$icon.Icon = Get-CachedIcon ([string]$view.icon)")
    applied = script.index("$script:lastState = $raw\n                $script:lastShown")
    confirmed = script.index(
        "[Console]::Out.WriteLine('APPLIED ' + $script:viewing + ' ' + $script:revision)"
    )
    assert cleared < icon < applied < confirmed


def test_the_host_script_does_not_confirm_a_state_the_shell_refused() -> None:
    """`NotifyIcon.Icon` e `.Text` não dizem se o Windows aceitou: a chamada nativa diz, e só o
    estado aceito libera a confirmação."""
    script = tray_host.host_script().read_text(encoding="ascii")

    icon = script.index("$icon.Icon = Get-CachedIcon ([string]$view.icon)")
    native = script.index(
        "if ([UniOverTrayNative]::ApplyIconAndTip($windowHandle, $iconId, $icon.Icon.Handle,"
        " $icon.Text)) {"
    )
    accepted = script.index("$script:lastState = $raw\n                $script:lastShown")
    pending = script.index("if ($raw -ne $script:lastState) { return }")
    confirmed = script.index(
        "[Console]::Out.WriteLine('APPLIED ' + $script:viewing + ' ' + $script:revision)"
    )
    assert icon < native < accepted < pending < confirmed
    assert "Flags = NifIcon | NifTip" in script
