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
        string here = AppDomain.CurrentDomain.BaseDirectory;
        string launcher = Path.Combine(here, "launcher.ps1");
        string powershell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
        // The scheduled task opens the copy beside the stable launcher, with the arguments of the downloaded installer:
        // it stays up with the launcher and ends with its code, so the task knows whether UniOver is running.
        if (args.Length == 2 && args[0] == "--check") return File.Exists(launcher) && File.Exists(powershell) ? 0 : 1;
        if (args.Length != 1) return 1;
        if (args[0] == "--run")
        {
            if (!File.Exists(launcher)) return 2;
            return Open(powershell, "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + launcher + "\"", true);
        }
        string script = Path.Combine(here, "tray-open.vbs");
        if (!File.Exists(script)) return 1;
        if (args[0] == "--check-tray") return 42;
        if (args[0] != "--tray") return 1;
        // The shortcut's working directory distinguishes a click from a login.
        // The existing script signals the tray and uses the launcher's single-instance mutex.
        return Open(Path.Combine(Environment.SystemDirectory, "wscript.exe"), "//B //Nologo \"" + script + "\"", false);
    }

    private static int Open(string program, string arguments, bool wait)
    {
        try
        {
            var start = new ProcessStartInfo(program, arguments);
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            using (var process = Process.Start(start))
            {
                if (process == null) return 1;
                if (!wait) return 0;
                process.WaitForExit();
                return process.ExitCode;
            }
        }
        catch (Exception error) { Trace.WriteLine(error.Message); return 1; }
    }
}
