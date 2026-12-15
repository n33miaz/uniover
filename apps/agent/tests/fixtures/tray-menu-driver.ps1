# Drives the menu of `tray-host.ps1` in the tests (see `support_tray_menu.py`): runs inside the script,
# in its own scope, in place of its last line. The steps of each test go inside the timer below.
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;
namespace UniOverTest {
    public static class Win {
        [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr w, uint m, IntPtr p, IntPtr l);
        [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr w, uint m, IntPtr p, IntPtr l);
        // The window a click at this point of the screen would reach.
        [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(System.Drawing.Point p);
        [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr w, out int process);
        // True when a click at this point would go to a window of this process (the menu or its shadow).
        public static bool Ours(int x, int y) {
            int process;
            GetWindowThreadProcessId(WindowFromPoint(new System.Drawing.Point(x, y)), out process);
            return process == System.Diagnostics.Process.GetCurrentProcess().Id;
        }


        // Another application on the desktop: its window has its own thread and message loop.
        public static IntPtr Other() {
            IntPtr handle = IntPtr.Zero;
            var ready = new System.Threading.ManualResetEvent(false);
            var thread = new System.Threading.Thread(delegate() {
                var form = new Form { ShowInTaskbar = false };
                form.Shown += delegate { handle = form.Handle; ready.Set(); };
                Application.Run(form);
            });
            thread.SetApartmentState(System.Threading.ApartmentState.STA);
            thread.IsBackground = true;
            thread.Start();
            ready.WaitOne(5000);
            return handle;
        }
    }
}
'@
function Get-IconRect {
    $rect = New-Object UniOverTrayNative+Rect
    $rect.Left, $rect.Top, $rect.Right, $rect.Bottom = $script:testIcon
    return $rect
}
function Say([string]$Line) { [IO.File]::AppendAllText($script:testOut, $Line + "`n") }
function Wait-Ui([int]$Milliseconds = 60) {
    $until = [DateTime]::UtcNow.AddMilliseconds($Milliseconds)
    do { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 5 }
    while ([DateTime]::UtcNow -lt $until)
}
function Send-Key([int]$Key) {
    [void][UniOverTest.Win]::PostMessage($menu.Handle, 0x100, [IntPtr]$Key, [IntPtr]1)
    [void][UniOverTest.Win]::PostMessage($menu.Handle, 0x101, [IntPtr]$Key, [IntPtr]1)
    Wait-Ui
}
function Send-Mouse([uint32]$Message, [int]$X, [int]$Y) {
    [void][UniOverTest.Win]::SendMessage(
        $menu.Handle, $Message, [IntPtr]::Zero, [IntPtr](($Y -shl 16) -bor $X))
}
# WinForms ignores the mouse until it leaves the point where the menu opened; here there is no real mouse.
function Free-Mouse {
    $type = [System.Windows.Forms.ToolStrip]
    $free = $type.GetField('InvalidMouseEnter', [Reflection.BindingFlags]'NonPublic,Static').GetValue($null)
    $type.GetField('mouseEnterWhenShown', $fields).SetValue($menu, $free)
}
function Get-Row([string]$Action) { $menu.Items | Where-Object { $_.Tag -eq $Action } }
# Without waiting: Windows soon notices that the real pointer is not there and takes the hover away.
function Move-To([string]$Action) {
    $b = (Get-Row $Action).Bounds
    Send-Mouse 0x200 ($b.X + [int]($b.Width / 2)) ($b.Y + [int]($b.Height / 2))
}
# WM_TRAYMOUSEMESSAGE with WM_RBUTTONUP: what the shell sends to the icon on a right click.
function Open-Menu {
    [void][UniOverTest.Win]::SendMessage($windowHandle, 0x800, [IntPtr]1, [IntPtr]0x205)
    Wait-Ui
    Free-Mouse
}
function Get-Selected { ($menu.Items | Where-Object { $_.Selected } | ForEach-Object { $_.Tag }) -join ',' }
function Get-Picture {
    if ($menu.psobject.Methods['Compose']) { return $menu.Compose() }
    $picture = New-Object System.Drawing.Bitmap($menu.Width, $menu.Height)
    $menu.DrawToBitmap($picture, (New-Object System.Drawing.Rectangle(0, 0, $menu.Width, $menu.Height)))
    return $picture
}
function Get-Hex($Picture, [double]$X, [double]$Y) {
    $k = $script:testDpi / 96
    '#' + $Picture.GetPixel([int]($X * $k), [int]($Y * $k)).ToArgb().ToString('x8').Substring(2)
}
# Rows and columns of a part that have ink (any colour but the one of its left edge): left top right bottom.
function Get-Ink($Picture, [System.Drawing.Rectangle]$Box) {
    $paper = $Picture.GetPixel($Box.X, $Box.Y + 1)
    $l = $t = 99999; $r = $b = -1
    for ($y = $Box.Top + 1; $y -lt $Box.Bottom - 1; $y++) { for ($x = $Box.Left; $x -lt $Box.Right; $x++) {
        $c = $Picture.GetPixel($x, $y)
        if ([Math]::Abs($c.R - $paper.R) + [Math]::Abs($c.G - $paper.G) + [Math]::Abs($c.B - $paper.B) -gt 90) {
            $l = [Math]::Min($l, $x); $r = [Math]::Max($r, $x); $t = [Math]::Min($t, $y); $b = [Math]::Max($b, $y)
        }
    } }
    "$($l - $Box.X) $($t - $Box.Y) $($r - $Box.X) $($b - $Box.Y)"
}
$testTimer = New-Object System.Windows.Forms.Timer
$testTimer.Interval = 500
$testTimer.add_Tick({
    $testTimer.Stop()
    try {
@STEPS@
    } catch { Say ('FAILED ' + $_.Exception.Message + ' ' + $_.InvocationInfo.PositionMessage) }
    Say 'DONE'
    $context.ExitThread()
})
$testTimer.Start()
[System.Windows.Forms.Application]::Run($context)
