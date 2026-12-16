# Checks the icon inside a built uniover.exe, read from its resources: every size the Windows shell asks for, PNG only at 256,
# and the brand green as the main opaque color of each frame.
# Somente ASCII; roda no Windows PowerShell 5.1 e no PowerShell 7.
[CmdletBinding()]
param([Parameter(Mandatory = $true)][string]$Exe)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
if (-not ('UniOverIconCheck.Native' -as [type])) {
    Add-Type -Namespace UniOverIconCheck -Name Native -MemberDefinition @'
delegate bool NameProc(IntPtr module, IntPtr type, IntPtr name, IntPtr state);
[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr LoadLibraryExW(string file, IntPtr reserved, uint flags);
[DllImport("kernel32.dll")] static extern bool FreeLibrary(IntPtr module);
[DllImport("kernel32.dll")] static extern bool EnumResourceNamesW(IntPtr module, IntPtr type, NameProc proc, IntPtr state);
[DllImport("kernel32.dll")] static extern IntPtr FindResourceW(IntPtr module, IntPtr name, IntPtr type);
[DllImport("kernel32.dll")] static extern IntPtr LoadResource(IntPtr module, IntPtr resource);
[DllImport("kernel32.dll")] static extern IntPtr LockResource(IntPtr data);
[DllImport("kernel32.dll")] static extern uint SizeofResource(IntPtr module, IntPtr resource);
static byte[] Read(IntPtr module, IntPtr name, int type) {
    IntPtr found = FindResourceW(module, name, (IntPtr)type);
    if (found == IntPtr.Zero) throw new System.InvalidOperationException("resource not found, type " + type);
    var bytes = new byte[SizeofResource(module, found)];
    Marshal.Copy(LockResource(LoadResource(module, found)), bytes, 0, bytes.Length);
    return bytes;
}
// The frames of the first icon group, the one Windows shows for the file.
public static byte[][] Frames(string file) {
    IntPtr module = LoadLibraryExW(file, IntPtr.Zero, 0x22);
    if (module == IntPtr.Zero) throw new System.ComponentModel.Win32Exception();
    try {
        byte[] group = null;
        NameProc first = delegate(IntPtr m, IntPtr type, IntPtr name, IntPtr state) { group = Read(m, name, 14); return false; };
        EnumResourceNamesW(module, (IntPtr)14, first, IntPtr.Zero);
        if (group == null) throw new System.InvalidOperationException("no icon group");
        var frames = new byte[System.BitConverter.ToUInt16(group, 4)][];
        for (int i = 0; i < frames.Length; i++) frames[i] = Read(module, (IntPtr)System.BitConverter.ToUInt16(group, 6 + 14 * i + 12), 3);
        return frames;
    } finally { FreeLibrary(module); }
}
'@
}

$brand = '3B6B4B'
$found = @{}
$problems = @()
foreach ($frame in [UniOverIconCheck.Native]::Frames((Resolve-Path -LiteralPath $Exe).Path)) {
    $counts = @{}
    if ($frame[0] -eq 0x89 -and $frame[1] -eq 0x50) {
        $stream = New-Object System.IO.MemoryStream (, $frame)
        $bitmap = New-Object System.Drawing.Bitmap $stream
        $size = $bitmap.Width
        if ($size -ne 256) { $problems += "the $size px frame is a PNG" }
        # Every fourth pixel is plenty to find the main color.
        for ($y = 0; $y -lt $size; $y += 4) {
            for ($x = 0; $x -lt $size; $x += 4) {
                $pixel = $bitmap.GetPixel($x, $y)
                if ($pixel.A -eq 255) { $counts['{0:X2}{1:X2}{2:X2}' -f $pixel.R, $pixel.G, $pixel.B]++ }
            }
        }
        $bitmap.Dispose(); $stream.Dispose()
    }
    else {
        $size = [BitConverter]::ToInt32($frame, 4)
        if ([BitConverter]::ToUInt16($frame, 14) -ne 32) { $problems += "the $size px frame is not 32-bit"; continue }
        for ($at = 40; $at -lt 40 + $size * $size * 4; $at += 4) {
            if ($frame[$at + 3] -eq 255) { $counts['{0:X2}{1:X2}{2:X2}' -f $frame[$at + 2], $frame[$at + 1], $frame[$at]]++ }
        }
    }
    $main = $counts.GetEnumerator() | Sort-Object -Property Value -Descending | Select-Object -First 1
    if ($main.Key -ne $brand) { $problems += "the main color of the $size px frame is #$($main.Key), not #$brand" }
    $found[$size] = $true
}
$missing = @(16, 20, 24, 32, 40, 48, 64, 128, 256 | Where-Object { -not $found.ContainsKey($_) })
if ($missing.Count -gt 0) { $problems += "missing sizes: $($missing -join ', ')" }
if ($problems.Count -gt 0) { throw ("icon of $Exe`n  " + ($problems -join "`n  ")) }
Write-Host ("icon: {0} frames ({1}), main color #{2}" -f $found.Count, (($found.Keys | Sort-Object) -join ', '), $brand)
