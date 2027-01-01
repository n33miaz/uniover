"""The right-click menu of the tray icon, drawn and driven on the real host script."""

from pathlib import Path

import pytest

from uniover_agent.core.tray_model import LOCK_LABELS, FilesItem, LockStep, TrayView

from .support_tray_menu import drive_menu
from .test_tray_comes_back import POWERSHELL

pytestmark = pytest.mark.skipif(not POWERSHELL.is_file(), reason="needs Windows PowerShell")

CONNECTED = TrayView("connected", False, "UniOver", detail="TV da sala ligada")
VIEWING = TrayView("viewing", False, "UniOver", None, "a" * 32, "Um aparelho está vendo")
ROWS = ["open", "status", "log", "update", "restart", "quit"]
LIGHT = {"surface": "#ffffff", "first": "#dcebdf", "line": "#d0dad0"}
DARK = {"surface": "#181f1a", "first": "#243a2b", "line": "#2f3b33"}
# Window position of the panel: the shadow takes the rest of the window.
LEFT, TOP = 20, 14


@pytest.mark.parametrize("scale", [100, 150])
def test_the_panel_has_the_approved_size_rows_and_centred_icons(tmp_path: Path, scale: int) -> None:
    said = drive_menu(
        tmp_path,
        CONNECTED,
        """
        Open-Menu
        $p = Get-Picture
        Say "$($menu.Panel.Width) $($menu.Panel.Height)"
        foreach ($i in $menu.Items) {
            if (-not $i.Available -or
                $i -isnot [System.Windows.Forms.ToolStripMenuItem]) { continue }
            $b = $i.Bounds; $k = $script:testDpi / 96
            $x, $w = [int](10 * $k), [int](24 * $k)
            $icon = New-Object System.Drawing.Rectangle(($b.X + $x), $b.Y, $w, $b.Height)
            $x, $w = [int](40 * $k), [int](190 * $k)
            $text = New-Object System.Drawing.Rectangle(($b.X + $x), $b.Y, $w, $b.Height)
            Say "$($i.Tag) $($b.Width) $($b.Height) $(Get-Ink $p $icon) $(Get-Ink $p $text)"
        }
        """,
        scale=scale,
    )
    k = scale / 100
    width, height = map(int, said[0].split())
    assert width == 260 * k
    assert height == pytest.approx(388 * k, abs=1)
    rows = [line.split() for line in said[1:]]
    assert [row[0] for row in rows] == ROWS
    for name, *numbers in rows:
        wide, tall, left, top, right, bottom, text_left, text_top, _, text_bottom = map(
            int, numbers
        )
        assert (wide, tall) == (242 * k, 40 * k), name
        # The 20 px icon starts 12 px from the row edge and the text 12 px after it.
        assert 2 * k <= left and right <= 22 * k, (name, numbers)
        assert text_left == pytest.approx(4 * k, abs=1.5 * k), (name, numbers)
        middle = tall / 2
        assert (top + bottom) / 2 == pytest.approx(middle, abs=1.5 * k), (name, numbers)
        # Capital letters and descenders pull the ink a little around the same centre line.
        assert (text_top + text_bottom) / 2 == pytest.approx(middle, abs=2.5 * k), (name, numbers)


@pytest.mark.parametrize("light", [True, False], ids=["light", "dark"])
def test_the_panel_is_rounded_bordered_shadowed_and_in_the_approved_colours(
    tmp_path: Path, light: bool
) -> None:
    said = drive_menu(
        tmp_path,
        CONNECTED,
        f"""
        Open-Menu
        Say "presented $($menu.Presented)"
        $p = Get-Picture
        $h = $menu.Panel.Height
        $first = (Get-Row 'open').Bounds
        Say (Get-Hex $p {LEFT + 30} {TOP + 6})
        Say (Get-Hex $p ($first.X + 200) ($first.Y + 5))
        Say (Get-Hex $p {LEFT + 130} {TOP})
        Say (Get-Hex $p {LEFT + 130} ($first.Y - 5))
        Say "alpha $($p.GetPixel({LEFT}, {TOP}).A) $($p.GetPixel({LEFT + 130}, {TOP + 200}).A)"
        $below = $p.GetPixel({LEFT + 130}, {TOP} + $h + 4).A
        Say "shadow $below $($p.GetPixel({LEFT + 130}, 0).A)"
        """,
        light=light,
    )
    want = LIGHT if light else DARK
    assert said[0] == "presented True"
    assert said[1:5] == [want["surface"], want["first"], want["line"], want["line"]]
    corner, body = map(int, said[5].split()[1:])
    assert corner < 40 and body == 255
    below, above = map(int, said[6].split()[1:])
    assert below > 15 and above <= 5


def test_each_state_has_its_dot_and_its_two_lines(tmp_path: Path) -> None:
    said = drive_menu(
        tmp_path,
        CONNECTED,
        r"""
        $base = Get-Content -Raw -Encoding UTF8 -LiteralPath $StatePath | ConvertFrom-Json
        Open-Menu
        $cases = @(@('connected', 'TV'), @('reconnecting', 'A'), @('error', ''),
            @('updating', 'B'), @('viewing', 'C'))
        foreach ($case in $cases) {
            $base.code, $base.status, $base.detail = $case[0], "$($case[0]) now", $case[1]
            [IO.File]::WriteAllText($StatePath, ($base | ConvertTo-Json -Depth 5))
            Wait-Ui 800
            $p = Get-Picture
            $b = $stateLabel.Bounds
            # The dot is the first ink of the row.
            $ink = (Get-Ink $p $b).Split(' ')
            $dot = $p.GetPixel($b.X + [int]$ink[0] + 7, $b.Y + [int]($b.Height / 2))
            $hex = $dot.ToArgb().ToString('x8').Substring(2)
            $shown = "$($stateLabel.Text) $($detailLabel.Available) $($detailLabel.Text)"
            Say "$($case[0]) #$hex $shown"
        }
        """,
    )
    assert [line.rstrip() for line in said] == [
        "connected #3b6b4b connected now True TV",
        "reconnecting #b7791f reconnecting now True A",
        "error #b3261e error now False",
        "updating #4776a6 updating now True B",
        "viewing #7b2fbe viewing now True C",
    ]


def test_the_stop_row_comes_first_and_keeps_the_open_menu_beside_the_icon(tmp_path: Path) -> None:
    said = drive_menu(
        tmp_path,
        CONNECTED,
        rf"""
        Open-Menu
        $before = $menu.Top + $menu.Panel.Bottom
        $base = Get-Content -Raw -Encoding UTF8 -LiteralPath $StatePath | ConvertFrom-Json
        $base.viewing = '{"a" * 32}'
        [IO.File]::WriteAllText($StatePath, ($base | ConvertTo-Json -Depth 5))
        Wait-Ui 800
        Say "$before $($menu.Top + $menu.Panel.Bottom)"
        $shown = $menu.Items | Where-Object {{
            $_.Available -and $_ -is [System.Windows.Forms.ToolStripMenuItem] }}
        Say (($shown | ForEach-Object {{ $_.Tag }}) -join ' ')
        """,
    )
    before, after = said[0].split()
    assert before == after
    assert said[1].split() == ["stop_screen", *ROWS]


@pytest.mark.parametrize(
    ("icon", "edge"),
    [((900, 1030, 924, 1054), "above"), ((1890, 1030, 1914, 1054), "corner")],
    ids=["above-the-icon", "screen-corner"],
)
def test_the_menu_opens_beside_the_icon_without_a_jump(
    tmp_path: Path, icon: tuple[int, int, int, int], edge: str
) -> None:
    said = drive_menu(
        tmp_path,
        CONNECTED,
        """
        $menu.add_LocationChanged({ if ($menu.Visible) { Say 'JUMP' } })
        $work = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
        # The icon of the test, moved into the taskbar of this screen.
        $script:testIcon = @(($work.Right - $script:testIcon[0]), ($work.Bottom + 10),
            ($work.Right - $script:testIcon[0] + 24), ($work.Bottom + 34))
        Open-Menu
        $s = $menu.RectangleToScreen($menu.Panel)
        Say "$($s.Left - $script:testIcon[0]) $($work.Right - $s.Right) $($work.Bottom - $s.Bottom)"
        """,
        icon=(30 if edge == "corner" else 900, *icon[1:]),
    )
    assert len(said) == 1, said
    from_icon, from_right, from_bottom = map(int, said[0].split())
    assert from_bottom == 8
    if edge == "corner":
        # Windows Forms keeps the whole window on the screen, and its shadow is 20 px wide.
        assert from_right == 20
    else:
        assert from_icon == 0


def test_the_menu_closes_on_escape_and_on_any_click_outside(tmp_path: Path) -> None:
    said = drive_menu(
        tmp_path,
        CONNECTED,
        """
        Open-Menu
        Send-Key 0x1B
        Say "escape $($menu.Visible)"
        Open-Menu
        # What Windows sends when the click goes to another application.
        [void][UniOverTest.Win]::SendMessage($menu.Handle, 0x1C, [IntPtr]::Zero, [IntPtr]1234)
        Say "other-app $($menu.Visible)"
        Open-Menu
        # Where a real click lands: the panel takes it, its shadow and clear corners let it through.
        $s = $menu.RectangleToScreen($menu.Panel)
        $spots = @(@(($s.Left + 130), ($s.Top + 200)), @(($s.Left + 130), ($s.Bottom + 4)),
            @(($s.Left + 1), ($s.Top + 1)), @(($s.Left + 130), ($menu.Bottom - 1)),
            @(($s.Left - 10), ($s.Top + 50)))
        Say ((@($spots | ForEach-Object {
            if ([UniOverTest.Win]::Ours($_[0], $_[1])) { 'menu' } else { 'through' }
        })) -join ' ')
        Send-Mouse 0x201 100 300
        Say "inside $($menu.Visible)"
        Send-Mouse 0x201 5 300
        Say "shadow $($menu.Visible)"
        Open-Menu
        # Inside the panel's square bounds, but in the transparent rounded corner.
        Send-Mouse 0x201 ($menu.Panel.X + 1) ($menu.Panel.Y + 1)
        Say "corner $($menu.Visible)"
        """,
    )
    assert said == [
        "escape False",
        "other-app False",
        "menu through through through through",
        "inside True",
        "shadow False",
        "corner False",
    ]


def test_arrows_walk_the_rows_and_enter_runs_the_one_in_focus(tmp_path: Path) -> None:
    said = drive_menu(
        tmp_path,
        CONNECTED,
        """
        Open-Menu
        $keys = @(0x28) * 7 + @(0x26) * 2
        $walk = foreach ($key in $keys) { Send-Key $key; Get-Selected }
        Say ($walk -join ' ')
        $console = [Console]::Out
        $heard = New-Object IO.StringWriter
        [Console]::SetOut($heard)
        Send-Key 0x0D
        [Console]::SetOut($console)
        Say (($heard.ToString() -split "`r?`n" | Where-Object { $_ -like 'ACTION*' }) -join '|')
        Say "$($menu.Visible)"
        """,
    )
    assert said == [" ".join([*ROWS, "open", "quit", "restart"]), "ACTION restart", "False"]


@pytest.mark.parametrize("light", [True, False], ids=["light", "dark"])
def test_hover_tints_every_row_and_the_keyboard_adds_a_ring(tmp_path: Path, light: bool) -> None:
    said = drive_menu(
        tmp_path,
        CONNECTED,
        """
        Open-Menu
        function Show-Row([string]$Action) {
            $p = Get-Picture
            $b = (Get-Row $Action).Bounds
            "$(Get-Hex $p ($b.X + 200) ($b.Y + 8)) $(Get-Hex $p ($b.X + 200) ($b.Y + 1))"
        }
        foreach ($action in 'open', 'status', 'quit') {
            Wait-Ui
            $rest = Show-Row $action
            Move-To $action
            Say "$rest $(Show-Row $action)"
        }
        Wait-Ui
        Send-Key 0x28
        Say "$(Get-Selected) $(Show-Row (Get-Selected))"
        Move-To 'log'
        Say (Show-Row 'log')
        """,
        light=light,
    )
    surface, soft = (LIGHT if light else DARK)["surface"], (LIGHT if light else DARK)["first"]
    stronger, accent = ("#c9dccd", "#3b6b4b") if light else ("#324b39", "#98c4a3")
    assert said[0].split() == [soft, soft, stronger, stronger]
    assert said[1].split() == [surface, surface, soft, soft]
    assert said[2].split() == [surface, surface, soft, soft]
    row, fill, ring = said[3].split()
    assert row in ROWS and fill in {soft, stronger}
    assert ring == accent
    assert said[4].split() == [soft, soft]


def test_an_open_menu_follows_the_windows_theme(tmp_path: Path) -> None:
    said = drive_menu(
        tmp_path,
        CONNECTED,
        f"""
        Open-Menu
        foreach ($light in 1, 0, 1) {{
            $script:testLight = $light
            $menu.Presented = $false
            Wait-Ui 800
            Say "$(Get-Hex (Get-Picture) {LEFT + 30} {TOP + 6}) $($menu.Presented)"
        }}
        $menu.Presented = $false
        Wait-Ui 800
        Say "idle $($menu.Presented)"
        """,
    )
    # The first pass changes nothing, so nothing is drawn again.
    assert said == ["#ffffff False", "#181f1a True", "#ffffff True", "idle False"]


def test_high_contrast_uses_the_system_colours(tmp_path: Path) -> None:
    said = drive_menu(
        tmp_path,
        CONNECTED,
        f"""
        $script:testHigh = $true
        Wait-Ui 500
        Open-Menu
        $system = [System.Drawing.SystemColors]
        $menuHex = '#' + $system::Menu.ToArgb().ToString('x8').Substring(2)
        Say "$(Get-Hex (Get-Picture) {LEFT + 30} {TOP + 6}) $menuHex"
        Move-To 'status'
        $b = (Get-Row 'status').Bounds
        $lit = '#' + $system::Highlight.ToArgb().ToString('x8').Substring(2)
        Say "$(Get-Hex (Get-Picture) ($b.X + 200) ($b.Y + 8)) $lit"
        """,
    )
    for line in said:
        drawn, system = line.split()
        assert drawn == system


def test_a_long_tv_name_stays_inside_the_panel(tmp_path: Path) -> None:
    view = TrayView(
        "connected", False, "UniOver", detail="Televisão da sala de estar do andar de cima ligada"
    )
    said = drive_menu(
        tmp_path,
        view,
        """
        Open-Menu
        $p = Get-Picture
        $b = $detailLabel.Bounds
        $ink = (Get-Ink $p $b).Split(' ')
        # The last few columns of the text: an ellipsis has ink only near the baseline.
        $tailWidth = [int](6 * $script:testDpi / 96)
        $tail = New-Object System.Drawing.Rectangle(($b.X + [int]$ink[2] - $tailWidth + 1), $b.Y,
            $tailWidth, $b.Height)
        Say "$($b.Width) $($ink -join ' ') $(Get-Ink $p $tail)"
        """,
    )
    width, left, top, right, bottom, _, tail_top, _, _ = map(int, said[0].split())
    assert 0 <= left < right < width
    assert tail_top > top + (bottom - top) // 2, said


def test_the_menu_entries_come_in_the_approved_order(tmp_path: Path) -> None:
    said = drive_menu(
        tmp_path,
        VIEWING,
        """
        Open-Menu
        $shown = $menu.Items | Where-Object { $_.Available } | ForEach-Object {
            if ($_ -is [System.Windows.Forms.ToolStripSeparator]) { '-' }
            elseif ($_ -is [System.Windows.Forms.ToolStripMenuItem]) { "$($_.Tag)=$($_.Text)" }
            else { [string]$_.Tag }
        }
        Say ($shown -join ',')
        """,
    )
    assert said == [
        "heading,caption,state,detail,line,stop_screen=Parar de mostrar a tela,open=Abrir uniover,"
        "status=Status,log=Ver Registro,split,update=Atualizar Agora,restart=Reiniciar,split,"
        "quit=Sair"
    ]


def test_a_folder_with_an_apostrophe_still_drives_the_menu(tmp_path: Path) -> None:
    folder = tmp_path / "O'Brien"
    folder.mkdir()
    assert drive_menu(folder, VIEWING, 'Open-Menu\nSay "open $($menu.Visible)"') == ["open True"]


def test_every_row_stays_on_the_screen_at_a_scale_too_tall_for_it(tmp_path: Path) -> None:
    said = drive_menu(
        tmp_path,
        VIEWING,
        """
        Open-Menu
        $work = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
        $panel = $menu.Panel
        $quit = (Get-Row 'quit').Bounds
        Say "$($panel.Contains($quit)) $($work.Contains($menu.RectangleToScreen($panel)))"
        """,
        scale=500,
    )
    assert said == ["True True"]


def test_a_new_revision_with_nothing_new_to_show_does_not_redraw(tmp_path: Path) -> None:
    said = drive_menu(
        tmp_path,
        CONNECTED,
        """
        $base = Get-Content -Raw -Encoding UTF8 -LiteralPath $StatePath | ConvertFrom-Json
        Open-Menu
        $script:drawn = 0
        $menu.add_Invalidated({ $script:drawn++ })
        function Write-Beat([int]$Revision) {
            $base.rev = $Revision
            [IO.File]::WriteAllText($StatePath, ($base | ConvertTo-Json -Depth 5))
            Wait-Ui 800
        }
        # The first write only settles the layout of the text this driver writes.
        Write-Beat 1
        $script:drawn = 0
        Write-Beat 2
        Say "same $($script:drawn) $($script:revision)"
        $base.detail = 'TV desligada'
        Write-Beat 3
        Say "changed $($script:drawn -gt 0) $($detailLabel.Text)"
        """,
    )
    assert said == ["same 0 2", "changed True TV desligada"]


def test_the_lock_row_follows_the_state_and_the_click_says_what_it_showed(tmp_path: Path) -> None:
    said = drive_menu(
        tmp_path,
        CONNECTED,
        r"""
        $base = Get-Content -Raw -Encoding UTF8 -LiteralPath $StatePath | ConvertFrom-Json
        Open-Menu
        Say "none $((Get-Row 'lock').Available) $($menu.Panel.Height)"
        $console = [Console]::Out
        foreach ($step in 'on', 'update', 'off', '') {
            $base.lock = $null
            if ($step) { $base.lock = @{ step = $step; label = "$step it" } }
            [IO.File]::WriteAllText($StatePath, ($base | ConvertTo-Json -Depth 5))
            Wait-Ui 800
            $row = Get-Row 'lock'
            if (-not $row.Available) { Say "gone $($menu.Panel.Height)"; continue }
            $heard = New-Object IO.StringWriter
            [Console]::SetOut($heard)
            $row.PerformClick()
            [Console]::SetOut($console)
            $sent = $heard.ToString() -split "`r?`n" | Where-Object { $_ -like 'ACTION*' }
            Say "$($row.Text)|$($row.AccessibleName)|$($sent -join ',')"
            Open-Menu
        }
        """,
    )
    height = said[0].split()[-1]
    assert said == [
        f"none False {height}",
        "on it|on it|ACTION lock on",
        "update it|update it|ACTION lock update",
        "off it|off it|ACTION lock off",
        f"gone {height}",
    ]


@pytest.mark.parametrize("step", ["on", "update", "off"])
def test_the_lock_row_has_an_icon_and_its_whole_text(tmp_path: Path, step: LockStep) -> None:
    said = drive_menu(
        tmp_path,
        TrayView("connected", False, "UniOver", lock=step),
        """
        Open-Menu
        $p = Get-Picture
        $b = (Get-Row 'lock').Bounds
        $icon = New-Object System.Drawing.Rectangle(($b.X + 10), $b.Y, 24, $b.Height)
        $text = New-Object System.Drawing.Rectangle(($b.X + 40), $b.Y, 200, $b.Height)
        Say "$((Get-Row 'lock').Text)"
        Say "$(Get-Ink $p $icon) $(Get-Ink $p $text)"
        """,
    )
    assert said[0] == LOCK_LABELS[step]
    left, _, right, _, text_left, _, text_right, _ = map(int, said[1].split())
    assert 2 <= left < right <= 22
    # The text ends before the 190 px it may use: nothing was cut.
    assert text_left < text_right < 185


@pytest.mark.parametrize(
    "item", [FilesItem("off", "01/01/2027"), FilesItem("off"), FilesItem("on")]
)
def test_the_files_row_shows_its_date_and_the_click_says_what_it_showed(
    tmp_path: Path, item: FilesItem
) -> None:
    said = drive_menu(
        tmp_path,
        TrayView("connected", False, "UniOver", files=item),
        r"""
        Open-Menu
        $row = Get-Row 'files'
        $p = Get-Picture
        $b = $row.Bounds
        $icon = New-Object System.Drawing.Rectangle(($b.X + 10), $b.Y, 24, $b.Height)
        $text = New-Object System.Drawing.Rectangle(($b.X + 40), $b.Y, 200, $b.Height)
        Say "$($row.AccessibleName)"
        Say "$(Get-Ink $p $icon) $(Get-Ink $p $text)"
        $console = [Console]::Out
        $heard = New-Object IO.StringWriter
        [Console]::SetOut($heard)
        $row.PerformClick()
        [Console]::SetOut($console)
        Say ($heard.ToString() -split "`r?`n" | Where-Object { $_ -like 'ACTION*' })
        """,
    )
    assert said[0] == f"Arquivos pelo celular: {item.detail}"
    left, _, right, _, text_left, _, text_right, _ = map(int, said[1].split())
    assert 2 <= left < right <= 22
    # Both lines end before the 190 px they may use: nothing was cut.
    assert text_left < text_right < 189
    assert said[2] == f"ACTION files {item.step}"


def test_the_shadow_alone_is_composed_without_drawing_the_panel(tmp_path: Path) -> None:
    said = drive_menu(
        tmp_path,
        CONNECTED,
        """
        Open-Menu
        $script:painted = 0
        $menu.add_Paint({ $script:painted++ })
        $menu.Compose($false, $true).Dispose()
        Say "shadow $($script:painted)"
        $menu.Compose($true, $false).Dispose()
        Say "panel $($script:painted -gt 0)"
        """,
    )
    assert said == ["shadow 0", "panel True"]


def test_the_shadow_is_composed_once_for_each_size_and_scale(tmp_path: Path) -> None:
    said = drive_menu(
        tmp_path,
        CONNECTED,
        """
        function Test-Gone($Picture) {
            try { [void]$Picture.GetPixel(0, 0); return $false } catch { return $true }
        }
        function Test-Same($One, $Two) {
            if ($One.Size -ne $Two.Size) { return $false }
            for ($y = 0; $y -lt $One.Height; $y += 3) { for ($x = 0; $x -lt $One.Width; $x += 3) {
                if ($One.GetPixel($x, $y) -ne $Two.GetPixel($x, $y)) { return $false }
            } }
            return $true
        }
        Open-Menu
        $first = $menu.Shadow()
        $menu.Invalidate(); Wait-Ui
        Say "repaint $([object]::ReferenceEquals($first, $menu.Shadow()))"
        Say "pixels $(Test-Same $first $menu.Compose($false, $true))"
        (Get-Row 'log').Available = $false
        Wait-Ui
        $shorter = $menu.Shadow()
        Say "size $(Test-Gone $first) $($shorter.Height -eq $menu.Height)"
        $menu.Look.Scale = $menu.Look.Scale * 1.25
        $scaled = $menu.Shadow()
        Say "scale $(Test-Gone $shorter) $(Test-Same $scaled $menu.Compose($false, $true))"
        $menu.Dispose()
        Say "disposed $(Test-Gone $scaled)"
        """,
    )
    assert said == [
        "repaint True",
        "pixels True",
        "size True True",
        "scale True True",
        "disposed True",
    ]
