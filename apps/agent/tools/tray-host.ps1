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
using System.Drawing.Imaging;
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
// Draws every part of the menu from one set of colours and one scale, in any Windows theme.
// Sizes are in pixels at 100 percent.
public sealed class UniOverMenuRenderer : ToolStripRenderer {
    public Color Surface, Line, Ink, Muted, Accent, Dot, First, FirstHover, Hover, HoverInk;
    public float Scale = 1f;
    public bool Keyboard;
    private static readonly StringFormat Tight = new StringFormat(StringFormat.GenericTypographic) {
        FormatFlags = StringFormatFlags.NoWrap | StringFormatFlags.MeasureTrailingSpaces,
        LineAlignment = StringAlignment.Center, Trimming = StringTrimming.EllipsisCharacter
    };
    private static void Smooth(Graphics g) {
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.PixelOffsetMode = PixelOffsetMode.Half;
        g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAlias;
    }
    private static GraphicsPath Rounded(RectangleF r, float radius) {
        GraphicsPath path = new GraphicsPath();
        float d = radius * 2;
        path.AddArc(r.X, r.Y, d, d, 180, 90);
        path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }
    // Text centred in the height of the box; `lead` is the width kept free before centred text.
    private float Write(Graphics g, string text, float size, bool bold, Color color, RectangleF box,
                        bool centred, float spacing, float lead) {
        using (Font font = new Font("Segoe UI", size * Scale, bold ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel))
        using (Brush brush = new SolidBrush(color)) {
            string[] parts = new string[] { text };
            if (spacing > 0) parts = Array.ConvertAll(text.ToCharArray(), delegate(char c) { return c.ToString(); });
            float[] widths = Array.ConvertAll(parts, delegate(string part) {
                return g.MeasureString(part, font, PointF.Empty, Tight).Width + spacing * Scale;
            });
            float total = lead;
            foreach (float width in widths) total += width;
            float x = box.X + (centred ? Math.Max(0, (box.Width - total) / 2) : 0) + lead;
            float start = x;
            for (int i = 0; i < parts.Length; i++) {
                float room = Math.Min(widths[i] + 1, box.Right - x);
                if (room > 0) g.DrawString(parts[i], font, brush, new RectangleF(x, box.Y, room, box.Height), Tight);
                x += widths[i];
            }
            return start;
        }
    }
    protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e) { e.Graphics.Clear(Surface); }
    protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e) { }
    protected override void OnRenderLabelBackground(ToolStripItemRenderEventArgs e) {
        if (e.Item.AccessibleRole != AccessibleRole.Separator) return;
        float thick = Math.Max(1, (float)Math.Round(Scale));
        using (Brush brush = new SolidBrush(Line))
            e.Graphics.FillRectangle(brush, 8 * Scale, (float)Math.Round(e.Item.Height - 5 * Scale), e.Item.Width - 16 * Scale, thick);
    }
    protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e) {
        Graphics g = e.Graphics;
        GraphicsState saved = g.Save();
        Smooth(g);
        bool first = "open".Equals(e.Item.Tag), on = e.Item.Selected;
        RectangleF row = new RectangleF(0, 0, e.Item.Width, e.Item.Height);
        using (GraphicsPath path = Rounded(row, 10 * Scale))
        using (Brush brush = new SolidBrush(on ? (first ? FirstHover : Hover) : (first ? First : Surface)))
            g.FillPath(brush, path);
        if (on && Keyboard) {
            row.Inflate(-Scale, -Scale);
            using (GraphicsPath path = Rounded(row, 9 * Scale))
            using (Pen pen = new Pen(Accent, 2 * Scale)) g.DrawPath(pen, path);
        }
        g.TranslateTransform(12 * Scale, (e.Item.Height - 20 * Scale) / 2);
        g.ScaleTransform(Scale, Scale);
        using (Pen pen = new Pen(on ? HoverInk : Ink, 1.7f)) UniOverMenuGlyph.Draw(g, pen, (string)e.Item.Tag);
        g.Restore(saved);
    }
    protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e) {
        Graphics g = e.Graphics;
        GraphicsState saved = g.Save();
        Smooth(g);
        string part = (string)e.Item.Tag, text = e.Item.Text;
        RectangleF box = new RectangleF(0, 0, e.Item.Width, e.Item.Height);
        if (part == "heading") Write(g, text, 16.8f, true, Accent, box, true, .336f, 0);
        else if (part == "caption") Write(g, text, 10.88f, false, Muted, box, true, .653f, 0);
        else if (part == "detail") Write(g, text, 12.48f, false, Muted, box, true, 0, 0);
        else if (part == "state") {
            float x = Write(g, text, 13.6f, true, Ink, box, true, 0, 22 * Scale) - 22 * Scale;
            using (Brush brush = new SolidBrush(Dot))
                g.FillEllipse(brush, x, (box.Height - 14 * Scale) / 2, 14 * Scale, 14 * Scale);
        } else {
            box = RectangleF.FromLTRB(44 * Scale, 0, box.Right - 12 * Scale, box.Bottom);
            Color ink = e.Item.Selected ? HoverInk : Ink;
            // A second line says what the click does, and since when.
            int cut = text.IndexOf('\n');
            if (cut > 0) {
                float half = box.Height / 2;
                Write(g, text.Substring(cut + 1), 11.2f, false, e.Item.Selected ? HoverInk : Muted,
                    new RectangleF(box.X, half, box.Width, half - 3 * Scale), false, 0, 0);
                text = text.Substring(0, cut);
                box = new RectangleF(box.X, 3 * Scale, box.Width, half - 2 * Scale);
            }
            Write(g, text, 13.6f, part == "open", ink, box, false, 0, 0);
        }
        g.Restore(saved);
    }
}
public static class UniOverMenuGlyph {
    // Strokes on a 20 by 20 grid.
    public static void Draw(Graphics g, Pen pen, string action) {
        pen.StartCap = pen.EndCap = LineCap.Round;
        pen.LineJoin = LineJoin.Round;
        if (action == "stop_screen") {
            g.DrawRectangle(pen, 3, 4, 14, 9);
            g.DrawLine(pen, 7, 17, 13, 17);
            g.DrawLine(pen, 7.5f, 6.5f, 12.5f, 10.5f);
            g.DrawLine(pen, 12.5f, 6.5f, 7.5f, 10.5f);
        } else if (action == "open") {
            g.DrawRectangle(pen, 3, 5.5f, 14, 10);
            g.DrawLine(pen, 3, 8.5f, 17, 8.5f);
        } else if (action == "status") {
            g.DrawEllipse(pen, 3, 3, 14, 14);
            g.DrawLine(pen, 10, 9, 10, 14);
            g.DrawLine(pen, 10, 6, 10, 6.5f);
        } else if (action == "log") {
            g.DrawRectangle(pen, 4.5f, 2.5f, 11, 15);
            for (int row = 7; row <= 13; row += 3) g.DrawLine(pen, 7, row, row == 13 ? 11 : 13, row);
        } else if (action == "lock") {
            g.DrawRectangle(pen, 4, 9, 12, 8);
            g.DrawArc(pen, 6.5f, 2.5f, 7, 7, 180, 180);
            g.DrawLine(pen, 6.5f, 6, 6.5f, 9);
            g.DrawLine(pen, 13.5f, 6, 13.5f, 9);
        } else if (action == "files") {
            g.DrawLines(pen, new PointF[] { new PointF(2.5f, 16), new PointF(2.5f, 4), new PointF(8, 4),
                new PointF(10, 6.5f), new PointF(17.5f, 6.5f), new PointF(17.5f, 16), new PointF(2.5f, 16) });
        } else if (action == "update" || action == "restart") {
            g.DrawArc(pen, 4, 4, 12, 12, 0, 314);
            g.DrawLines(pen, new PointF[] { new PointF(15.5f, 3), new PointF(15.5f, 6.5f), new PointF(12, 6.5f) });
            if (action == "update") g.DrawLine(pen, 10, 7, 10, 11);
        } else if (action == "quit") {
            g.DrawArc(pen, 4, 3.67f, 12, 12, 228.2f, -276.4f);
            g.DrawLine(pen, 10, 2.5f, 10, 9.5f);
        }
    }
}
// A layered window: smooth rounded corners and the soft shadow need transparency per pixel.
public sealed class UniOverMenu : ContextMenuStrip {
    public readonly UniOverMenuRenderer Look = new UniOverMenuRenderer();
    private static readonly Padding Halo = new Padding(20, 14, 20, 26);
    private const float Radius = 14, ShadowDrop = 6, ShadowBlur = 10, ShadowInk = .16f;
    private bool queued;
    private Point pointer;
    [StructLayout(LayoutKind.Sequential)] private struct Blend { public byte Op, Flags, Alpha, Format; }
    [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr window);
    [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr window, IntPtr dc);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr dc, IntPtr item);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr item);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr dc);
    [DllImport("user32.dll")] private static extern bool UpdateLayeredWindow(IntPtr window, IntPtr screen,
        IntPtr place, ref Size size, IntPtr source, ref Point origin, int key, ref Blend blend, int flags);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr after,
        int x, int y, int width, int height, int flags);
    // The shadow has its own window under the panel: layered and transparent, so every click on it
    // reaches the window under it. A shadow pixel of the menu's own window would take the click.
    private sealed class Shade : NativeWindow {
        public Shade() {
            CreateParams made = new CreateParams();
            made.Style = unchecked((int)0x80000000);
            made.ExStyle = 0x80000 | 0x20 | 0x80 | 0x8 | 0x8000000;
            CreateHandle(made);
        }
    }
    private Shade shade;
    public bool Presented;
    public UniOverMenu() { Renderer = Look; AutoSize = false; DropShadowEnabled = false; }
    protected override CreateParams CreateParams {
        get { CreateParams made = base.CreateParams; made.ExStyle |= 0x80000; return made; }
    }
    private int Px(float value) { return (int)Math.Round(value * Look.Scale); }
    // The visible panel inside the window, without the shadow.
    public Rectangle Panel {
        get {
            return Rectangle.FromLTRB(Px(Halo.Left), Px(Halo.Top), Width - Px(Halo.Right), Height - Px(Halo.Bottom));
        }
    }
    // One column inside the panel: the stock engine reserves margins and pins the rows to the window edge.
    private sealed class Column : System.Windows.Forms.Layout.LayoutEngine {
        public override bool Layout(object container, LayoutEventArgs e) { ((UniOverMenu)container).Stack(); return false; }
    }
    private static readonly Column Engine = new Column();
    public override System.Windows.Forms.Layout.LayoutEngine LayoutEngine { get { return Engine; } }
    private void Stack() {
        int x = Px(Halo.Left + 9), y = Px(Halo.Top + 9);
        foreach (ToolStripItem item in Items) {
            if (!item.Available) continue;
            y += item.Margin.Top;
            // A menu item takes the left padding off its own position (ToolStripMenuItem.SetBounds).
            SetItemLocation(item, new Point(item is ToolStripMenuItem ? x + Padding.Left : x, y));
            y += item.Height;
        }
        Size = new Size(Px(Halo.Left) + Px(260) + Px(Halo.Right), y + Px(Halo.Bottom + 9));
    }
    private float Edge(float x, float y, RectangleF box) {
        float radius = Radius * Look.Scale;
        float dx = Math.Abs(x - box.X - box.Width / 2) - box.Width / 2 + radius;
        float dy = Math.Abs(y - box.Y - box.Height / 2) - box.Height / 2 + radius;
        float ox = Math.Max(dx, 0), oy = Math.Max(dy, 0);
        return (float)Math.Sqrt(ox * ox + oy * oy) + Math.Min(Math.Max(dx, dy), 0) - radius;
    }
    // Where the window goes; WinForms moves it to the pointer while it opens unless this is set.
    private Point? place;
    public Point? Place { get { return place; } set { place = value; if (value.HasValue) Location = value.Value; } }
    protected override void SetBoundsCore(int x, int y, int width, int height, BoundsSpecified given) {
        if (place.HasValue) { x = place.Value.X; y = place.Value.Y; given |= BoundsSpecified.Location; }
        base.SetBoundsCore(x, y, width, height, given);
    }
    private static float Share(float value) { return Math.Max(0, Math.Min(1, value)); }
    // What the user sees: the panel over its shadow.
    public Bitmap Compose() { return Compose(true, true); }
    public Bitmap Compose(bool withPanel, bool withShadow) {
        Rectangle all = new Rectangle(0, 0, Width, Height);
        Bitmap picture = new Bitmap(Width, Height, PixelFormat.Format32bppPArgb);
        if (withPanel) DrawToBitmap(picture, all);
        BitmapData data = picture.LockBits(all, ImageLockMode.ReadWrite, PixelFormat.Format32bppPArgb);
        int[] px = new int[Width * Height];
        Marshal.Copy(data.Scan0, px, 0, px.Length);
        RectangleF panel = Panel;
        float scale = Look.Scale, border = Math.Max(1, (float)Math.Round(scale));
        for (int i = 0; i < px.Length; i++) {
            float x = i % Width + .5f, y = i / Width + .5f, far = Edge(x, y, panel);
            float body = Share(.5f - far), inner = Share(.5f - far - border);
            float under = body == 1 || !withShadow ? 0 : ShadowInk
                / (1 + (float)Math.Exp(1.7f * Edge(x, y - ShadowDrop * scale, panel) / (ShadowBlur * scale)));
            if (!withPanel) body = 0;
            Color ink = Color.FromArgb(px[i]);
            px[i] = Color.FromArgb((int)Math.Round(255 * (body + (1 - body) * under)),
                (int)(body * (ink.R * inner + Look.Line.R * (1 - inner))),
                (int)(body * (ink.G * inner + Look.Line.G * (1 - inner))),
                (int)(body * (ink.B * inner + Look.Line.B * (1 - inner)))).ToArgb();
        }
        Marshal.Copy(px, 0, data.Scan0, px.Length);
        picture.UnlockBits(data);
        return picture;
    }
    // The shadow changes only with the size and the scale. The menu owns it: callers do not dispose it.
    private Bitmap shadow;
    private float shadowScale;
    public Bitmap Shadow() {
        if (shadow == null || shadow.Width != Width || shadow.Height != Height || shadowScale != Look.Scale) {
            ForgetShadow();
            shadow = Compose(false, true);
            shadowScale = Look.Scale;
        }
        return shadow;
    }
    private void ForgetShadow() {
        if (shadow != null) { shadow.Dispose(); shadow = null; }
    }
    private static bool Show(IntPtr window, Bitmap picture) {
        IntPtr screen = GetDC(IntPtr.Zero), memory = CreateCompatibleDC(screen);
        IntPtr bits = picture.GetHbitmap(Color.FromArgb(0)), before = SelectObject(memory, bits);
        Size size = picture.Size;
        Point origin = Point.Empty;
        Blend blend = new Blend { Alpha = 255, Format = 1 };
        bool shown = UpdateLayeredWindow(window, screen, IntPtr.Zero, ref size, memory, ref origin, 0, ref blend, 2);
        SelectObject(memory, before);
        DeleteObject(bits);
        DeleteDC(memory);
        ReleaseDC(IntPtr.Zero, screen);
        return shown;
    }
    private void Present() {
        queued = false;
        if (!Visible) return;
        if (shade == null) shade = new Shade();
        using (Bitmap panel = Compose(true, false)) {
            Presented = Show(Handle, panel) & Show(shade.Handle, Shadow());
        }
        FollowShade();
    }
    // Right under the menu, at its place: SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW.
    private void FollowShade() {
        if (shade != null && Visible) SetWindowPos(shade.Handle, Handle, Left, Top, 0, 0, 0x1 | 0x10 | 0x40);
    }
    protected override void OnLocationChanged(EventArgs e) { base.OnLocationChanged(e); FollowShade(); }
    // SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_HIDEWINDOW.
    protected override void OnClosed(ToolStripDropDownClosedEventArgs e) {
        if (shade != null) SetWindowPos(shade.Handle, IntPtr.Zero, 0, 0, 0, 0, 0x1 | 0x2 | 0x4 | 0x10 | 0x80);
        base.OnClosed(e);
    }
    protected override void Dispose(bool disposing) {
        if (shade != null) { shade.DestroyHandle(); shade = null; }
        if (disposing) ForgetShadow();
        base.Dispose(disposing);
    }
    protected override void OnInvalidated(InvalidateEventArgs e) {
        base.OnInvalidated(e);
        if (queued || !Visible) return;
        queued = true;
        BeginInvoke(new MethodInvoker(Present));
    }
    protected override void OnOpening(System.ComponentModel.CancelEventArgs e) { Look.Keyboard = false; base.OnOpening(e); }
    protected override void OnOpened(EventArgs e) { base.OnOpened(e); Present(); }
    protected override void WndProc(ref Message m) {
        base.WndProc(ref m);
        // WM_ACTIVATEAPP: the click went to another application. WinForms only notices on its next message.
        if (m.Msg == 0x1C && m.WParam == IntPtr.Zero && Visible) Close(ToolStripDropDownCloseReason.AppFocusChange);
    }
    // The keyboard shows a ring on the row in focus; moving the mouse takes it away.
    protected override bool ProcessDialogKey(Keys key) {
        Look.Keyboard = true;
        pointer = PointToClient(MousePosition);
        Invalidate();
        return base.ProcessDialogKey(key);
    }
    protected override void OnMouseMove(MouseEventArgs e) {
        if (Look.Keyboard && e.Location != pointer) { Look.Keyboard = false; Invalidate(); }
        base.OnMouseMove(e);
    }
    // The shadow belongs to the window but not to the panel: a click there is a click outside.
    protected override void OnMouseDown(MouseEventArgs e) {
        // The rounded corners are transparent: only the rounded shape counts as the panel.
        if (Panel.Contains(e.Location) && Edge(e.X + .5f, e.Y + .5f, Panel) <= .5f) base.OnMouseDown(e);
        else Close(ToolStripDropDownCloseReason.AppClicked);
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
$menu = New-Object UniOverMenu
# Space above and height of each part, in pixels at 100 percent; the actions are 40 px rows.
$boxes = @{ heading = 6, 25.2; caption = 2, 16.3; state = 6, 20.6; detail = 0, 18.7; line = 0, 17; split = 0, 9 }
function Add-Label([string]$Part, [string]$Text) {
    $label = New-Object System.Windows.Forms.ToolStripLabel($Text)
    $label.Tag = $Part
    $label.AutoSize = $false
    [void]$menu.Items.Add($label)
    return $label
}
function Add-Separator([string]$Part) { (Add-Label $Part '').AccessibleRole = [System.Windows.Forms.AccessibleRole]::Separator }
[void](Add-Label 'heading' 'uniover')
$caption = Add-Label 'caption' 'AGENTE DESTE PC'
$caption.AccessibleName = 'Agente deste PC'
$stateLabel = Add-Label 'state' 'Iniciando'
$stateLabel.AccessibleName = 'Estado do agente: iniciando'
# One short line about the state (the TV, or why the connection dropped), written by the agent.
$detailLabel = Add-Label 'detail' ''
$detailLabel.Available = $false
Add-Separator 'line'
foreach ($entry in $initial.menu) {
    if ($null -eq $entry) {
        Add-Separator 'split'
        continue
    }
    $action = [string]$entry.action
    $item = New-Object System.Windows.Forms.ToolStripMenuItem([string]$entry.label)
    $item.Tag = $action
    $item.AutoSize = $false
    $item.AccessibleName = [string]$entry.label
    $item.add_Click({
        param($sender, $eventArgs)
        $command = 'ACTION ' + $sender.Tag
        # O pedido de parar leva a visualizacao que o menu mostrava: nunca derruba uma posterior.
        if ($sender.Tag -eq 'stop_screen') { $command += ' ' + $script:menuViewing }
        # O da trava leva o que o texto dele dizia fazer.
        if ($sender.Tag -eq 'lock') { $command += ' ' + $script:lockStep }
        # O dos arquivos tambem.
        if ($sender.Tag -eq 'files') { $command += ' ' + $script:filesStep }
        [Console]::Out.WriteLine($command)
        [Console]::Out.Flush()
    })
    if ($action -eq 'stop_screen') {
        $item.Available = $false
        $script:stopItem = $item
    }
    if ($action -eq 'lock') {
        $item.Available = $false
        $script:lockItem = $item
    }
    if ($action -eq 'files') {
        $item.Available = $false
        $script:filesItem = $item
        $script:filesName = [string]$entry.label
    }
    [void]$menu.Items.Add($item)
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

$lightColors = @{
    Surface = '#ffffff'; Line = '#d0dad0'; Ink = '#17201a'; HoverInk = '#17201a'; Muted = '#5c6c60'
    Accent = '#3b6b4b'; First = '#dcebdf'; Hover = '#dcebdf'; FirstHover = '#c9dccd'
}
$darkColors = @{
    Surface = '#181f1a'; Line = '#2f3b33'; Ink = '#e9efea'; HoverInk = '#e9efea'; Muted = '#8fa093'
    Accent = '#98c4a3'; First = '#243a2b'; Hover = '#243a2b'; FirstHover = '#324b39'
}
$systemColors = @{
    Surface = 'Menu'; Line = 'MenuText'; Ink = 'MenuText'; HoverInk = 'HighlightText'; Muted = 'MenuText'
    Accent = 'MenuText'; First = 'Menu'; Hover = 'Highlight'; FirstHover = 'Highlight'; Dot = 'Highlight'
}
# The state comes as an ASCII code (`code`): Windows PowerShell 5.1 reads this file in the ANSI code page, so
# an accented text here would never match the UTF-8 text of the JSON.
$dotColors = @{
    connected = '#3b6b4b'; reconnecting = '#b7791f'; error = '#b3261e'; updating = '#4776a6'; viewing = '#7b2fbe'
}
function Apply-Theme {
    $light = 1
    try {
        $value = Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' -Name AppsUseLightTheme -ErrorAction Stop
        $light = [int]$value.AppsUseLightTheme
    } catch { }
    $colors = if ($light -eq 0) { $darkColors } else { $lightColors }
    $dot = $dotColors[$script:stateCode]
    $menu.Look.Dot = [System.Drawing.ColorTranslator]::FromHtml($(if ($dot) { $dot } else { $dotColors.connected }))
    if ([System.Windows.Forms.SystemInformation]::HighContrast) { $colors = $systemColors }
    foreach ($name in $colors.Keys) { $menu.Look.$name = [System.Drawing.ColorTranslator]::FromHtml($colors[$name]) }
    $menu.Invalidate()
}

# The scale of the display, or less when the menu with every row and its shadow would not fit the screen
# of the icon: Windows caps the height of the window, and the last rows would fall outside it.
function Get-MenuScale {
    $dpi = [UniOverTrayNative]::GetDpiForWindow($windowHandle)
    if ($dpi -lt 96) { $dpi = 96 }
    $rect = Get-IconRect
    $screen = if ($null -eq $rect) { [System.Windows.Forms.Screen]::PrimaryScreen }
        else { [System.Windows.Forms.Screen]::FromPoint((New-Object System.Drawing.Point($rect.Left, $rect.Top))) }
    # Window height at 100 percent: shadow (14 + 26), inner padding (9 + 9) and every part.
    $height = 58
    foreach ($item in $menu.Items) {
        # Most PCs never show this row: it takes room only while it is there.
        if (@('lock', 'files') -contains $item.Tag -and -not $item.Available) { continue }
        $box = $boxes[[string]$item.Tag]
        if ($null -eq $box) { $box = 0, 40 }
        $height += $box[0] + $box[1]
    }
    # The 8 px left over absorb the rounding of each part.
    return [Math]::Min($dpi / 96.0, ($screen.WorkingArea.Height - 8) / $height)
}

function Apply-Dpi {
    $scale = Get-MenuScale
    if ($scale -eq $script:lastScale) { return }
    $script:lastScale = $scale
    $menu.SuspendLayout()
    $menu.Look.Scale = $scale
    foreach ($item in $menu.Items) {
        $box = $boxes[[string]$item.Tag]
        if ($null -eq $box) { $box = 0, 40 }
        $item.Margin = New-Object System.Windows.Forms.Padding(0, [int][Math]::Round($box[0] * $scale), 0, 0)
        $item.Size = New-Object System.Drawing.Size([int][Math]::Round(242 * $scale), [int][Math]::Round($box[1] * $scale))
    }
    $menu.ResumeLayout($true)
    Apply-Theme
}

# The panel opens this far from the icon, the taskbar and the screen edges (pixels at 100 percent).
$menuGap = 8
function Place-Menu {
    $rect = Get-IconRect
    if ($null -eq $rect) { $menu.Place = $null; return }
    $center = New-Object System.Drawing.Point([int](($rect.Left + $rect.Right) / 2), [int](($rect.Top + $rect.Bottom) / 2))
    $work = [System.Windows.Forms.Screen]::FromPoint($center).WorkingArea
    $panel = $menu.Panel
    $gap = [int][Math]::Round($menuGap * $menu.Look.Scale)
    $x = $rect.Left
    $y = $rect.Top - $gap - $panel.Height
    if ($rect.Bottom -le $work.Top + 2) { $y = $rect.Bottom + $gap }
    elseif ($rect.Left -ge $work.Right - 2) { $x = $rect.Left - $gap - $panel.Width; $y = $rect.Top }
    elseif ($rect.Right -le $work.Left + 2) { $x = $rect.Right + $gap; $y = $rect.Top }
    $x = [Math]::Max($work.Left + $gap, [Math]::Min($x, $work.Right - $gap - $panel.Width))
    $y = [Math]::Max($work.Top + $gap, [Math]::Min($y, $work.Bottom - $gap - $panel.Height))
    $menu.Place = New-Object System.Drawing.Point(($x - $panel.X), ($y - $panel.Y))
}

# The menu gets its place before it shows: it never appears at the pointer and then jumps.
$menu.add_Opening({ $script:menuViewing = $script:viewing; Place-Menu })
# An item that appears or leaves while the menu is open keeps it beside the icon.
$menu.add_SizeChanged({ if ($menu.Visible) { Place-Menu } })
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
# The applied state without its write number.
$script:lastShown = ''
$script:stateCode = ''
$script:viewing = ''
$script:revision = ''
$script:menuViewing = ''
$script:lastError = ''
$lastTheme = ''
$lastScale = 0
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
        # Only the write number changed (the agent rewrites every 2 s): confirm it without redrawing.
        $shown = $raw -replace ',\s*"rev":\s*\d+\s*\}\s*$', '}'
        if ($raw -ne $script:lastState -and $shown -ceq $script:lastShown) {
            $view = $raw | ConvertFrom-Json
            # A balloon equal to the previous one is still a new warning.
            if (-not $view.balloon) {
                $script:revision = [string]$view.rev
                $script:lastState = $raw
            }
        }
        if ($raw -ne $script:lastState) {
            # So volta a valer depois de aplicado por inteiro: uma falha no meio nao e confirmada.
            $script:lastShown = ''
            $script:lastState = ''
            $view = $raw | ConvertFrom-Json
            if ($view.exit) { $context.ExitThread(); return }
            $script:stateCode = [string]$view.code
            $stateLabel.Text = [string]$view.status
            $stateLabel.AccessibleName = 'Estado do agente: ' + [string]$view.status
            $detailLabel.Text = [string]$view.detail
            $detailLabel.Available = [bool]$view.detail
            $script:viewing = [string]$view.viewing
            $script:revision = [string]$view.rev
            # Menu ja aberto quando a visualizacao comecou: o item que surge agora vale para ela.
            if (-not $script:menuViewing) { $script:menuViewing = $script:viewing }
            if ($null -ne $script:stopItem) { $script:stopItem.Available = [bool]$script:viewing }
            if ($null -ne $script:lockItem) {
                $script:lockStep = [string]$view.lock.step
                if ($script:lockStep) {
                    $script:lockItem.Text = [string]$view.lock.label
                    $script:lockItem.AccessibleName = $script:lockItem.Text
                }
                $script:lockItem.Available = [bool]$script:lockStep
            }
            if ($null -ne $script:filesItem) {
                $script:filesStep = [string]$view.files.step
                if ($script:filesStep) {
                    $script:filesItem.Text = $script:filesName + "`n" + [string]$view.files.detail
                    $script:filesItem.AccessibleName = $script:filesName + ': ' + [string]$view.files.detail
                }
                $script:filesItem.Available = [bool]$script:filesStep
            }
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
                $script:lastShown = $shown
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
