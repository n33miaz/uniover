using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;

[assembly: AssemblyTitle("uniover")]
[assembly: AssemblyProduct("uniover")]

internal static class TrayEntry
{
    private static int Main(string[] args)
    {
        if (args.Length != 1) return 1;
        string script = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tray-open.vbs");
        if (!File.Exists(script)) return 1;
        if (args[0] == "--check-tray") return 42;
        if (args[0] != "--tray") return 1;
        try
        {
            // The shortcut's working directory distinguishes a click from a login.
            // The existing script signals the tray and uses the launcher's single-instance mutex.
            var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "wscript.exe"),
                "//B //Nologo \"" + script + "\"");
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            using (var process = Process.Start(start)) { return process == null ? 1 : 0; }
        }
        catch (Exception error) { Trace.WriteLine(error.Message); return 1; }
    }
}
