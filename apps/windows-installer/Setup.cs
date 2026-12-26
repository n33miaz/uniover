using System;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace UniOver.Installer
{
    // Everything the window needs that is not drawing: where the installation lives, how install-windows.ps1 is called,
    // how this program becomes %LOCALAPPDATA%\UniOver\uniover.exe and how that copy starts the agent.
    public static class Setup
    {
        public const string ProgramName = "uniover.exe";
        // The one name of the program on Windows: file properties, window title and message box.
        public const string AppName = "uniover";

        public static string Anchor()
        {
            var local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (string.IsNullOrEmpty(local)) local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            return Path.Combine(local, "UniOver");
        }

        // The same rule as launcher.ps1: the first line of location.txt when it names an existing folder, else the anchor.
        public static string InstallBase(string anchor)
        {
            try
            {
                var text = File.ReadAllText(Path.Combine(anchor, "location.txt"), Encoding.UTF8).Split('\n')[0].Trim();
                if (text.Length > 0 && Path.IsPathRooted(text) && Directory.Exists(text)) return text;
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (ArgumentException) { }
            return anchor;
        }

        public static string PageFile(string anchor)
        {
            return Path.Combine(InstallBase(anchor), "web", "conectar.html");
        }

        public static bool IsInstalled(string anchor)
        {
            var root = InstallBase(anchor);
            return Directory.Exists(Path.Combine(root, "app")) || Directory.Exists(Path.Combine(root, "agent-src"));
        }

        public static string PowerShell()
        {
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "WindowsPowerShell", "v1.0", "powershell.exe");
        }

        // One argument for the Windows command line (CommandLineToArgvW rules): backslashes only double before a quote.
        public static string Quote(string value)
        {
            var text = new StringBuilder("\"");
            int slashes = 0;
            foreach (char c in value)
            {
                if (c == '\\') { slashes++; continue; }
                text.Append('\\', c == '"' ? slashes * 2 + 1 : slashes);
                text.Append(c);
                slashes = 0;
            }
            return text.Append('\\', slashes * 2).Append('"').ToString();
        }

        public static string Sha256(Stream content)
        {
            using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(content)).Replace("-", "").ToLowerInvariant();
        }

        // One text value inside a PowerShell command. PowerShell also closes a single-quoted text with the curly quotes.
        static string Literal(string value)
        {
            return "'" + Regex.Replace(value, "['\u2018\u2019\u201A\u201B]", "$0$0") + "'";
        }

        // The hashes come from what this program carries. The script file is read once and only those bytes run, so a file
        // that changed on disk stops here (exit code 3); the script checks the package the same way.
        public static string InstallArguments(string script, string scriptSha256, string package, string packageSha256, string commit, string channel, string installDir, bool secureDesktop)
        {
            var line = "$ErrorActionPreference = 'Stop'; $bytes = [IO.File]::ReadAllBytes(" + Literal(script) + "); " +
                "$hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes)).Replace('-', ''); " +
                "if ($hash -ne " + Literal(scriptSha256) + ") { exit 3 }; " +
                "& ([scriptblock]::Create([Text.Encoding]::UTF8.GetString($bytes)))" +
                " -Package " + Literal(package) + " -PackageSha256 " + Literal(packageSha256) +
                " -Commit " + commit + " -Ref " + channel + " -NoBrowser" +
                " -SecureDesktop " + (secureDesktop ? "on" : "off");
            if (!string.IsNullOrEmpty(installDir)) line += " -InstallDir " + Literal(installDir);
            return "-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command " + Quote(line);
        }

        // Copies this program to the anchor. A running uniover.exe cannot be overwritten but can be renamed: it moves to
        // uniover.exe.old (removed by the next install or by the uninstaller) and keeps running until the agent restarts.
        public static void PlaceExecutable(string source, string target)
        {
            PlaceExecutable(source, target, File.Move);
        }

        public static void PlaceExecutable(string source, string target, Action<string, string> move)
        {
            if (string.Equals(Path.GetFullPath(source), Path.GetFullPath(target), StringComparison.OrdinalIgnoreCase)) return;
            Directory.CreateDirectory(Path.GetDirectoryName(target));
            var fresh = target + ".new";
            var old = target + ".old";
            File.Copy(source, fresh, true);
            try
            {
                File.Copy(fresh, target, true);
                File.Delete(fresh);
                return;
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            if (File.Exists(old)) File.Delete(old);
            move(target, old);
            try { move(fresh, target); }
            catch
            {
                // Without this the task would point at a program that is no longer there.
                if (!File.Exists(target)) move(old, target);
                throw;
            }
        }

        // What the scheduled task runs: the stable launcher, hidden, as a child of this process, so the agent shows up
        // under uniover.exe. The task ends (and its repetition can start it again) when the launcher ends.
        public static int RunAgent(string anchor)
        {
            var launcher = Path.Combine(anchor, "launcher.ps1");
            if (!File.Exists(launcher)) return 2;
            var start = new ProcessStartInfo(PowerShell(), "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File " + Quote(launcher));
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.WorkingDirectory = anchor;
            using (var process = Process.Start(start))
            {
                process.WaitForExit();
                return process.ExitCode;
            }
        }
    }
}
