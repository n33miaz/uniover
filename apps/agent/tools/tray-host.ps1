param([Parameter(Mandatory = $true)][string]$StatePath, [switch]$Probe, [int]$ProbeHoldSeconds = 0, [int]$ParentPid = 0)

# Processo visual da bandeja. Recebe estado por arquivo atomico e devolve no stdout somente nomes de acoes e a
# confirmacao do estado aplicado no icone.
# O processo Python continua dono do comportamento e volta ao pystray se este host nao abrir.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

Add-Type -ReferencedAssemblies @('System.Windows.Forms.dll', 'System.Drawing.dll') -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Windows.Forms;
public static class UniOverTrayNative {
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct Identifier {
        public uint Size; public IntPtr Window; public uint Id; public Guid Guid;
    }
    [DllImport("shell32.dll", ExactSpelling=true)]
    public static extern int Shell_NotifyIconGetRect(ref Identifier id, out Rect rect);
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] private struct NotifyIconData {
        public uint Size; public IntPtr Window; public uint Id, Flags, CallbackMessage; public IntPtr Icon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string Tip;
        public uint State, StateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=256)] public string Info;
        public uint Timeout;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=64)] public string InfoTitle;
        public uint InfoFlags; public Guid Guid; public IntPtr BalloonIcon;
    }
    private const uint NimModify = 1;
    private static readonly uint NotifyIconDataSize = (uint)Marshal.SizeOf(typeof(NotifyIconData));
    [DllImport("shell32.dll", ExactSpelling=true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool Shell_NotifyIconW(uint message, ref NotifyIconData data);
    public static bool IsIconRegistered(IntPtr window, uint id) {
        // Sem flags, o Windows localiza o icone sem alterar sua aparencia nem depender da area de icones ocultos.
        var data = new NotifyIconData { Size = NotifyIconDataSize, Window = window, Id = id };
        return Shell_NotifyIconW(NimModify, ref data);
    }
    private const uint NifIcon = 0x2, NifTip = 0x4;
    public static bool ApplyIconAndTip(IntPtr window, uint id, IntPtr icon, string tip) {
        // As propriedades do NotifyIcon descartam o retorno do Windows: esta chamada diz se o icone e a dica valeram.
        var data = new NotifyIconData {
            Size = NotifyIconDataSize, Window = window, Id = id, Flags = NifIcon | NifTip, Icon = icon, Tip = tip
        };
        return Shell_NotifyIconW(NimModify, ref data);
    }
    [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);
}
public sealed class UniOverMenuColors : ProfessionalColorTable {
    public Color Surface = Color.White;
    public Color Selected = Color.FromArgb(232, 241, 233);
    public Color Border = Color.FromArgb(59, 107, 75);
    public override Color ToolStripDropDownBackground { get { return Surface; } }
    public override Color MenuItemSelected { get { return Selected; } }
    public override Color MenuItemSelectedGradientBegin { get { return Selected; } }
    public override Color MenuItemSelectedGradientEnd { get { return Selected; } }
    public override Color MenuItemBorder { get { return Border; } }
    public override Color ImageMarginGradientBegin { get { return Surface; } }
    public override Color ImageMarginGradientMiddle { get { return Surface; } }
    public override Color ImageMarginGradientEnd { get { return Surface; } }
    public override Color SeparatorDark { get { return Border; } }
    public override Color SeparatorLight { get { return Surface; } }
}
public sealed class UniOverMenuRenderer : ToolStripProfessionalRenderer {
    public UniOverMenuRenderer(ProfessionalColorTable table) : base(table) { }
    // The menu items are taller than their natural height, so the text rectangle laid out for the
    // natural height must be centred again in the real item height.
    public static Rectangle CenterText(Rectangle text, int itemHeight) {
        text.Y = (itemHeight - text.Height) / 2;
        return text;
    }
    protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e) {
        if (e.Item is ToolStripMenuItem) e.TextRectangle = CenterText(e.TextRectangle, e.Item.Height);
        base.OnRenderItemText(e);
    }
}
// High contrast uses the system renderer, which keeps the same text position, so it centres too.
public sealed class UniOverSystemMenuRenderer : ToolStripSystemRenderer {
    protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e) {
        if (e.Item is ToolStripMenuItem)
            e.TextRectangle = UniOverMenuRenderer.CenterText(e.TextRectangle, e.Item.Height);
        base.OnRenderItemText(e);
    }
}
public static class UniOverMenuGlyph {
    public static Bitmap Dot(Color color, int size) {
        Bitmap image = new Bitmap(size, size);
        using (Graphics g = Graphics.FromImage(image)) {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            int inset = Math.Max(2, size / 5);
            using (Brush brush = new SolidBrush(color))
                g.FillEllipse(brush, inset, inset, size - inset * 2, size - inset * 2);
        }
        return image;
    }
    public static Bitmap Action(string action, Color color, int size) {
        Bitmap image = new Bitmap(size, size);
        using (Graphics g = Graphics.FromImage(image)) {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            float unit = size / 20f;
            using (Pen pen = new Pen(color, Math.Max(1.5f, 1.7f * unit))) {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                pen.LineJoin = LineJoin.Round;
                if (action == "stop_screen") {
                    g.DrawRectangle(pen, 3 * unit, 4 * unit, 14 * unit, 10 * unit);
                    g.DrawLine(pen, 7 * unit, 17 * unit, 13 * unit, 17 * unit);
                    g.DrawLine(pen, 7 * unit, 6 * unit, 13 * unit, 12 * unit);
                    g.DrawLine(pen, 13 * unit, 6 * unit, 7 * unit, 12 * unit);
                } else if (action == "open") {
                    g.DrawRectangle(pen, 3 * unit, 5 * unit, 14 * unit, 11 * unit);
                    g.DrawLine(pen, 3 * unit, 8 * unit, 17 * unit, 8 * unit);
                } else if (action == "status") {
                    g.DrawEllipse(pen, 3 * unit, 3 * unit, 14 * unit, 14 * unit);
                    g.DrawLine(pen, 10 * unit, 9 * unit, 10 * unit, 14 * unit);
                    g.DrawLine(pen, 10 * unit, 6 * unit, 10 * unit, 6.5f * unit);
                } else if (action == "log") {
                    g.DrawRectangle(pen, 4 * unit, 2 * unit, 12 * unit, 16 * unit);
                    for (int row = 7; row <= 13; row += 3)
                        g.DrawLine(pen, 7 * unit, row * unit, 13 * unit, row * unit);
                } else if (action == "update" || action == "restart") {
                    g.DrawArc(pen, 3 * unit, 3 * unit, 14 * unit, 14 * unit, 35, 285);
                    g.DrawLine(pen, 15 * unit, 3 * unit, 17 * unit, 7 * unit);
                    g.DrawLine(pen, 17 * unit, 7 * unit, 13 * unit, 7 * unit);
                    if (action == "update") g.DrawLine(pen, 10 * unit, 7 * unit, 10 * unit, 13 * unit);
                } else if (action == "quit") {
                    g.DrawArc(pen, 3 * unit, 3 * unit, 14 * unit, 14 * unit, 125, 290);
                    g.DrawLine(pen, 10 * unit, 2 * unit, 10 * unit, 10 * unit);
                }
            }
        }
        return image;
    }
}
'@

[void][UniOverTrayNative]::SetProcessDpiAwarenessContext([IntPtr](-4))
[System.Windows.Forms.Application]::EnableVisualStyles()
function Read-StateText([string]$Path) {
    # A leitura curta nao pode bloquear a troca atomica do arquivo feita pelo agente.
    $sharing = [System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete
    $stream = [System.IO.File]::Open($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, $sharing)
    $reader = $null
    try {
        $reader = [System.IO.StreamReader]::new($stream, [System.Text.Encoding]::UTF8)
        return $reader.ReadToEnd()
    } finally {
        if ($null -ne $reader) { $reader.Dispose() }
        else { $stream.Dispose() }
    }
}

$initial = Read-StateText $StatePath | ConvertFrom-Json
if (-not $initial.icon -or -not (Test-Path -LiteralPath $initial.icon)) { throw 'icone inicial ausente' }

$context = New-Object System.Windows.Forms.ApplicationContext
$icon = New-Object System.Windows.Forms.NotifyIcon
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$menu.ShowImageMargin = $true
$menu.ShowCheckMargin = $false
$menu.Padding = New-Object System.Windows.Forms.Padding(8)
$menu.RenderMode = [System.Windows.Forms.ToolStripRenderMode]::Professional
$colors = New-Object UniOverMenuColors
$brandedRenderer = New-Object UniOverMenuRenderer($colors)
$menu.Renderer = $brandedRenderer
$systemRenderer = New-Object UniOverSystemMenuRenderer
$heading = New-Object System.Windows.Forms.ToolStripLabel('UniOver')
$heading.Font = New-Object System.Drawing.Font('Segoe UI', 12, [System.Drawing.FontStyle]::Bold)
$heading.AutoSize = $false
$heading.Height = 38
$heading.AccessibleName = 'UniOver'
[void]$menu.Items.Add($heading)
$caption = New-Object System.Windows.Forms.ToolStripLabel('AGENTE DESTE PC')
$caption.AutoSize = $false
$caption.Font = New-Object System.Drawing.Font('Segoe UI', 8, [System.Drawing.FontStyle]::Regular)
$caption.Height = 22
$caption.AccessibleName = 'Agente deste PC'
[void]$menu.Items.Add($caption)
$stateLabel = New-Object System.Windows.Forms.ToolStripLabel('Iniciando')
$stateLabel.AutoSize = $false
$stateLabel.Font = New-Object System.Drawing.Font('Segoe UI', 9, [System.Drawing.FontStyle]::Bold)
$stateLabel.Height = 40
$stateLabel.TextImageRelation = [System.Windows.Forms.TextImageRelation]::ImageBeforeText
$stateLabel.ImageScaling = [System.Windows.Forms.ToolStripItemImageScaling]::None
$stateLabel.Margin = New-Object System.Windows.Forms.Padding(4, 4, 4, 8)
$stateLabel.AccessibleName = 'Estado do agente: iniciando'
[void]$menu.Items.Add($stateLabel)
# O que fazer quando a rede caiu (sem internet, servidor fora, PC sem rede): o texto vem do agente
# e o item so aparece quando ha aviso.
$hintLabel = New-Object System.Windows.Forms.ToolStripLabel('')
$hintLabel.Font = New-Object System.Drawing.Font('Segoe UI', 8, [System.Drawing.FontStyle]::Regular)
$hintLabel.TextAlign = [System.Drawing.ContentAlignment]::MiddleLeft
$hintLabel.Margin = New-Object System.Windows.Forms.Padding(4, 0, 4, 8)
$hintLabel.Available = $false
[void]$menu.Items.Add($hintLabel)
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$actionItems = @()
foreach ($entry in $initial.menu) {
    if ($null -eq $entry) {
        [void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
        continue
    }
    $action = [string]$entry.action
    $item = New-Object System.Windows.Forms.ToolStripMenuItem([string]$entry.label)
    $item.Tag = $action
    $item.AutoSize = $false
    $item.Height = 44
    $item.ImageScaling = [System.Windows.Forms.ToolStripItemImageScaling]::None
    $item.Font = New-Object System.Drawing.Font('Segoe UI', 9, [System.Drawing.FontStyle]::Regular)
    if ($action -eq 'open') { $item.Font = New-Object System.Drawing.Font('Segoe UI', 9, [System.Drawing.FontStyle]::Bold) }
    $item.AccessibleName = [string]$entry.label
    $item.add_Click({
        param($sender, $eventArgs)
        $command = 'ACTION ' + $sender.Tag
        # O pedido de parar leva a visualizacao que o menu mostrava: nunca derruba uma posterior.
        if ($sender.Tag -eq 'stop_screen') { $command += ' ' + $script:menuViewing }
        [Console]::Out.WriteLine($command)
        [Console]::Out.Flush()
    })
    if ($action -eq 'stop_screen') {
        $item.Available = $false
        $script:stopItem = $item
    }
    [void]$menu.Items.Add($item)
    $actionItems += $item
}
$icon.ContextMenuStrip = $menu
$icon.Icon = New-Object System.Drawing.Icon([string]$initial.icon)
$icon.Text = ([string]$initial.title).Substring(0, [Math]::Min(63, ([string]$initial.title).Length))
$icon.Visible = $true

$fields = [System.Reflection.BindingFlags]'NonPublic,Instance'
$nativeWindow = $icon.GetType().GetField('window', $fields).GetValue($icon)
$windowHandle = $nativeWindow.Handle
$iconId = [uint32]$icon.GetType().GetField('id', $fields).GetValue($icon)
if ($windowHandle -eq [IntPtr]::Zero -or $iconId -ne 1) { throw 'identificador estavel do icone indisponivel' }

function Get-IconRect {
    $identifier = New-Object UniOverTrayNative+Identifier
    $identifier.Size = [uint32][System.Runtime.InteropServices.Marshal]::SizeOf([type][UniOverTrayNative+Identifier])
    $identifier.Window = $windowHandle
    $identifier.Id = $iconId
    $rect = New-Object UniOverTrayNative+Rect
    if ([UniOverTrayNative]::Shell_NotifyIconGetRect([ref]$identifier, [ref]$rect) -ne 0) { return $null }
    return $rect
}

function Apply-Theme {
    $high = [System.Windows.Forms.SystemInformation]::HighContrast
    $light = 1
    try {
        $value = Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' -Name AppsUseLightTheme -ErrorAction Stop
        $light = [int]$value.AppsUseLightTheme
    } catch { }
    if ($high) {
        $menu.Renderer = $systemRenderer
        $background = [System.Drawing.SystemColors]::Menu
        $foreground = [System.Drawing.SystemColors]::MenuText
        $accent = [System.Drawing.SystemColors]::Highlight
        $muted = [System.Drawing.SystemColors]::GrayText
        $statusSurface = [System.Drawing.SystemColors]::Control
        $statusInk = $foreground
    } elseif ($light -eq 0) {
        $menu.Renderer = $brandedRenderer
        $background = [System.Drawing.ColorTranslator]::FromHtml('#1e2820')
        $foreground = [System.Drawing.ColorTranslator]::FromHtml('#e9efea')
        $accent = [System.Drawing.ColorTranslator]::FromHtml('#98c4a3')
        $muted = [System.Drawing.ColorTranslator]::FromHtml('#b0bdb3')
        $selected = [System.Drawing.ColorTranslator]::FromHtml('#2f3b33')
        $statusSurface = [System.Drawing.ColorTranslator]::FromHtml('#29352c')
        $statusInk = $foreground
    } else {
        $menu.Renderer = $brandedRenderer
        $background = [System.Drawing.ColorTranslator]::FromHtml('#ffffff')
        $foreground = [System.Drawing.ColorTranslator]::FromHtml('#17201a')
        $accent = [System.Drawing.ColorTranslator]::FromHtml('#3b6b4b')
        $muted = [System.Drawing.ColorTranslator]::FromHtml('#46544a')
        $selected = [System.Drawing.ColorTranslator]::FromHtml('#e8f1e9')
        $statusSurface = [System.Drawing.ColorTranslator]::FromHtml('#f2f5f1')
        $statusInk = $foreground
    }
    if (-not $high) {
        $colors.Surface = $background
        $colors.Selected = $selected
        $colors.Border = $accent
    }
    $menu.BackColor = $background
    $menu.ForeColor = $foreground
    $heading.ForeColor = $accent
    $caption.ForeColor = $muted
    $hintLabel.ForeColor = $muted
    $stateLabel.BackColor = $statusSurface
    $stateLabel.ForeColor = $statusInk
    $dot = $accent
    # O estado vem como codigo ASCII (`code`), nao pelo texto acentuado: o Windows PowerShell 5.1 le este arquivo
    # na pagina de codigo ANSI e um literal com acento nunca casaria com o texto UTF-8 do JSON.
    if ($script:stateCode -eq 'reconnecting') {
        $dot = if ($high) { [System.Drawing.SystemColors]::Highlight } else { [System.Drawing.ColorTranslator]::FromHtml('#b7791f') }
    } elseif ($script:stateCode -eq 'error') {
        $dot = if ($high) { [System.Drawing.SystemColors]::Highlight } else { [System.Drawing.ColorTranslator]::FromHtml('#b3261e') }
    } elseif ($script:stateCode -eq 'updating') {
        $dot = if ($high) { [System.Drawing.SystemColors]::Highlight } else { [System.Drawing.ColorTranslator]::FromHtml('#4776a6') }
    } elseif ($script:stateCode -eq 'viewing') {
        $dot = if ($high) { [System.Drawing.SystemColors]::Highlight } else { [System.Drawing.ColorTranslator]::FromHtml('#7b2fbe') }
    }
    $glyphSize = [int][Math]::Ceiling(18 * [Math]::Max(96, $script:lastDpi) / 96.0)
    $previousDot = $stateLabel.Image
    $stateLabel.Image = [UniOverMenuGlyph]::Dot($dot, $glyphSize)
    if ($null -ne $previousDot) { $previousDot.Dispose() }
    foreach ($item in $menu.Items) {
        if ($item -is [System.Windows.Forms.ToolStripMenuItem]) {
            $item.BackColor = $background
            $item.ForeColor = $foreground
            $previousIcon = $item.Image
            $item.Image = [UniOverMenuGlyph]::Action([string]$item.Tag, $foreground, $glyphSize)
            if ($null -ne $previousIcon) { $previousIcon.Dispose() }
        }
    }
}

function Apply-Dpi {
    $dpi = [UniOverTrayNative]::GetDpiForWindow($windowHandle)
    if ($dpi -lt 96) { $dpi = 96 }
    if ($dpi -eq $script:lastDpi) { return }
    $script:lastDpi = $dpi
    $scale = $dpi / 96.0
    $heading.Width = [int][Math]::Ceiling(280 * $scale)
    $heading.Height = [int][Math]::Ceiling(38 * $scale)
    $caption.Width = [int][Math]::Ceiling(280 * $scale)
    $caption.Height = [int][Math]::Ceiling(22 * $scale)
    $stateLabel.Width = [int][Math]::Ceiling(272 * $scale)
    $stateLabel.Height = [int][Math]::Ceiling(40 * $scale)
    foreach ($item in $menu.Items) {
        if ($item -is [System.Windows.Forms.ToolStripMenuItem]) {
            $item.Width = [int][Math]::Ceiling(280 * $scale)
            $item.Height = [int][Math]::Ceiling(44 * $scale)
        }
    }
    Apply-Theme
}

function Place-Menu {
    $rect = Get-IconRect
    if ($null -eq $rect) { return }
    $center = New-Object System.Drawing.Point([int](($rect.Left + $rect.Right) / 2), [int](($rect.Top + $rect.Bottom) / 2))
    $work = [System.Windows.Forms.Screen]::FromPoint($center).WorkingArea
    $size = $menu.GetPreferredSize([System.Drawing.Size]::Empty)
    $x = $rect.Left
    $y = $rect.Top - $size.Height
    if ($rect.Bottom -le $work.Top + 2) { $y = $rect.Bottom }
    elseif ($rect.Left -ge $work.Right - 2) { $x = $rect.Left - $size.Width; $y = $rect.Top }
    elseif ($rect.Right -le $work.Left + 2) { $x = $rect.Right; $y = $rect.Top }
    $x = [Math]::Max($work.Left, [Math]::Min($x, $work.Right - $size.Width))
    $y = [Math]::Max($work.Top, [Math]::Min($y, $work.Bottom - $size.Height))
    $menu.Location = New-Object System.Drawing.Point($x, $y)
}

$menu.add_Opening({ $script:menuViewing = $script:viewing })
$menu.add_Opened({ Place-Menu })
$icon.add_MouseClick({ param($sender, $eventArgs)
    if ($eventArgs.Button -eq [System.Windows.Forms.MouseButtons]::Left) {
        [Console]::Out.WriteLine('ACTION open')
        [Console]::Out.Flush()
    }
})

# Animacao de "atualizando": o agente manda os quadros (`spin_in` abre o recorte, `spin` repete, `spin_out` fecha) e este
# temporizador so troca o icone. A lista `spinPlaylist` toca uma vez; depois `spinLoop` repete ate o estado mudar.
$script:spinPlaylist = @()
$script:spinLoop = @()
$script:spinIndex = 0
$script:spinMs = 40
$script:spinFinal = ''
# O icone parado do estado atual (`icon`): socorro de um quadro que falta ou nao abre.
$script:spinStatic = ''
$script:spinning = $false
$script:iconCache = @{}
$spinTimer = New-Object System.Windows.Forms.Timer
$spinTimer.Interval = 40
function Get-CachedIcon([string]$Path) {
    if (-not $script:iconCache.ContainsKey($Path)) { $script:iconCache[$Path] = New-Object System.Drawing.Icon($Path) }
    return $script:iconCache[$Path]
}
function Set-TrayIcon([string]$Path) {
    if (-not $Path) { return $false }
    if ($Path -eq [string]$script:currentIcon) { return $true }
    if (-not (Test-Path -LiteralPath $Path)) { return $false }
    try { $loaded = Get-CachedIcon $Path } catch { return $false }
    $icon.Icon = $loaded
    $script:currentIcon = $Path
    return $true
}
function Show-FrameIcon([string]$Path) {
    if (-not (Set-TrayIcon $Path)) { [void](Set-TrayIcon $script:spinStatic) }
}
function Set-SpinPlan($view) {
    $script:spinStatic = [string]$view.icon
    $loop = @($view.spin | Where-Object { $_ })
    if ($loop.Count -gt 0) {
        if (-not $script:spinning) {
            $script:spinPlaylist = @($view.spin_in | Where-Object { $_ })
            $script:spinIndex = 0
        }
        $script:spinLoop = $loop
        $script:spinning = $true
        $script:spinMs = [Math]::Max(20, [int]$view.spin_ms)
        if ($script:spinPlaylist.Count -eq 0) { $spinTimer.Interval = $script:spinMs }
        else { $spinTimer.Interval = [Math]::Max(20, [int]$view.fade_ms) }
        $script:spinFinal = ''
    } elseif ($script:spinning) {
        $script:spinLoop = @()
        $script:spinning = $false
        $script:spinPlaylist = @($view.spin_out | Where-Object { $_ })
        $script:spinFinal = [string]$view.icon
        $spinTimer.Interval = [Math]::Max(20, [int]$view.fade_ms)
    } elseif ($script:spinFinal) {
        $script:spinFinal = [string]$view.icon
    }
    if (($script:spinPlaylist.Count + $script:spinLoop.Count) -gt 0) { $spinTimer.Start() }
}
function Step-Spin {
    try {
        if ($script:spinPlaylist.Count -gt 0) {
            Show-FrameIcon $script:spinPlaylist[0]
            $script:spinPlaylist = @($script:spinPlaylist | Select-Object -Skip 1)
            if ($script:spinPlaylist.Count -eq 0 -and $script:spinLoop.Count -gt 0) {
                $spinTimer.Interval = $script:spinMs
            }
            return
        }
        if ($script:spinLoop.Count -gt 0) {
            Show-FrameIcon $script:spinLoop[$script:spinIndex % $script:spinLoop.Count]
            $script:spinIndex++
            return
        }
        if ($script:spinFinal) { Show-FrameIcon $script:spinFinal; $script:spinFinal = '' }
        $spinTimer.Stop()
    } catch {
        $script:spinPlaylist = @()
        $script:spinLoop = @()
        $script:spinFinal = ''
        $spinTimer.Stop()
        try { [void](Set-TrayIcon $script:spinStatic) } catch { }
    }
}
$spinTimer.add_Tick({ Step-Spin })
$lastState = ''
$script:stateCode = ''
$script:viewing = ''
$script:revision = ''
$script:menuViewing = ''
$script:lastError = ''
$lastTheme = ''
$lastDpi = 0
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 350
$script:parentCheckAt = [DateTime]::MinValue
$timer.add_Tick({
    try {
        # O processo do agente que abriu este icone sumiu (morto por fora): o icone sai junto, para o supervisor abrir
        # um novo que fale com um agente vivo, sem um orfao segurando o arquivo de estado.
        if ($ParentPid -gt 0 -and [DateTime]::UtcNow -ge $script:parentCheckAt) {
            $script:parentCheckAt = [DateTime]::UtcNow.AddSeconds(2)
            if ($null -eq (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { $context.ExitThread(); return }
        }
        $theme = "{0}|{1}" -f [System.Windows.Forms.SystemInformation]::HighContrast, (Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' -Name AppsUseLightTheme -ErrorAction SilentlyContinue).AppsUseLightTheme
        if ($theme -ne $lastTheme) { Apply-Theme; $script:lastTheme = $theme }
        Apply-Dpi
        $raw = Read-StateText $StatePath
        if ($raw -ne $script:lastState) {
            # So volta a valer depois de aplicado por inteiro: uma falha no meio nao e confirmada.
            $script:lastState = ''
            $view = $raw | ConvertFrom-Json
            if ($view.exit) { $context.ExitThread(); return }
            $script:stateCode = [string]$view.code
            $stateLabel.Text = [string]$view.status
            $stateLabel.AccessibleName = 'Estado do agente: ' + [string]$view.status
            $hintLines = @($view.hint | Where-Object { $_ })
            $hintLabel.Text = $hintLines -join "`r`n"
            $hintLabel.AccessibleName = $hintLines -join ' '
            $hintLabel.Available = ($hintLines.Count -gt 0)
            $script:viewing = [string]$view.viewing
            $script:revision = [string]$view.rev
            # Menu ja aberto quando a visualizacao comecou: o item que surge agora vale para ela.
            if (-not $script:menuViewing) { $script:menuViewing = $script:viewing }
            if ($null -ne $script:stopItem) { $script:stopItem.Available = [bool]$script:viewing }
            Apply-Theme
            $title = [string]$view.title
            $icon.Text = $title.Substring(0, [Math]::Min(63, $title.Length))
            Set-SpinPlan $view
            if ([string]$view.icon -ne [string]$script:currentIcon -and $script:spinPlaylist.Count -eq 0 -and $script:spinLoop.Count -eq 0) {
                # Os icones ficam no cache (a animacao os reusa): nenhum e descartado na troca.
                $icon.Icon = Get-CachedIcon ([string]$view.icon)
                $script:currentIcon = [string]$view.icon
            }
            # Recusado pelo Windows, o estado fica pendente e o proximo tique aplica de novo.
            if ([UniOverTrayNative]::ApplyIconAndTip($windowHandle, $iconId, $icon.Icon.Handle, $icon.Text)) {
                if ($view.balloon -and $view.balloon.message) {
                    $icon.BalloonTipTitle = [string]$view.balloon.title
                    $icon.BalloonTipText = [string]$view.balloon.message
                    $icon.ShowBalloonTip(5000)
                }
                $script:lastState = $raw
            }
        }
        if (-not [UniOverTrayNative]::IsIconRegistered($windowHandle, $iconId)) {
            # Forca um novo registro se a bandeja perdeu o icone. O proximo tique confere o resultado.
            $icon.Visible = $false
            $icon.Visible = $true
            return
        }
        if ($raw -ne $script:lastState) { return }
        # A thread da interface confirma somente enquanto o Windows reconhece o icone e o estado lido.
        [Console]::Out.WriteLine('APPLIED ' + $script:viewing + ' ' + $script:revision)
        [Console]::Out.Flush()
        $script:lastError = ''
    } catch {
        # A falha repetida e tentada de novo a cada volta: vai ao registro uma vez so.
        if ($_.Exception.Message -ne $script:lastError) {
            $script:lastError = $_.Exception.Message
            [Console]::Error.WriteLine($script:lastError)
        }
    }
})

try {
    Apply-Dpi
    if (-not [UniOverTrayNative]::IsIconRegistered($windowHandle, $iconId)) {
        throw 'o Windows nao registrou o icone da bandeja'
    }
    $timer.Start()
    [Console]::Out.WriteLine('READY')
    if ($Probe) {
        $rect = Get-IconRect
        if ($null -eq $rect) { [Console]::Out.WriteLine('RECT unavailable') }
        else {
            [Console]::Out.WriteLine("RECT $($rect.Left) $($rect.Top) $($rect.Right) $($rect.Bottom)")
            Place-Menu
            [Console]::Out.WriteLine("MENU $($menu.Location.X) $($menu.Location.Y)")
            $menu.Show((New-Object System.Drawing.Point($rect.Left, $rect.Top)))
            [System.Windows.Forms.Application]::DoEvents()
            [Console]::Out.WriteLine("OPEN $($menu.Location.X) $($menu.Location.Y) $($menu.Width) $($menu.Height)")
            if ($ProbeHoldSeconds -gt 0 -and $ProbeHoldSeconds -le 10) {
                Start-Sleep -Seconds $ProbeHoldSeconds
            }
            $menu.Close()
        }
    }
    [Console]::Out.Flush()
    [System.Windows.Forms.Application]::Run($context)
} finally {
    $timer.Stop()
    $timer.Dispose()
    $spinTimer.Stop()
    $spinTimer.Dispose()
    $icon.Visible = $false
    if ($null -ne $icon.Icon) { $icon.Icon.Dispose() }
    $icon.Dispose()
    $menu.Dispose()
    $context.Dispose()
}
