using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;

namespace UniOver.Installer
{
    // build.ps1 generates this for the program; the window under test only needs it to compile.
    static class BuildInfo { public const string Version = "0.0.0", Commit = "", Channel = "main"; }
}

namespace UniOver.Installer.Tests
{
    // Plain runner: the installer builds with the csc.exe that ships with Windows, so the tests do too (no test package).
    static class Runner
    {
        static string fixtures;
        static string scratch;
        static int failed;

        [STAThread]
        static int Main(string[] args)
        {
            fixtures = args[0];
            scratch = Path.Combine(args[1], "t" + Guid.NewGuid().ToString("N").Substring(0, 8));
            Directory.CreateDirectory(scratch);
            var tests = new Dictionary<string, Action>
            {
                { "pairing page gives title, code, steps and the same QR as segno", PairingPage },
                { "script progress page decodes entities and marks the current step", ScriptProgressPage },
                { "failed script page is bad and marks the failed step", ScriptFailedPage },
                { "done script page is ok with every step done", ScriptDonePage },
                { "the pairing code stays on screen when the QR cannot be drawn", CodeWithoutQr },
                { "an unknown QR drawing gives no QR instead of a wrong one", UnknownQr },
                { "arguments are quoted for the Windows command line", Quoting },
                { "install arguments carry the package, the channel and the choices", InstallArguments },
                { "install arguments leave the folder out when none was chosen", InstallArgumentsDefaultFolder },
                { "only the script and the package this program carries are used", OnlyEmbeddedInputs },
                { "the page lives in the folder the pointer names, else in the anchor", PageFile },
                { "an existing installation is detected in the anchor or the pointer", Installed },
                { "the program is placed next to the launcher", PlaceNew },
                { "a running program is moved aside and replaced", PlaceOverRunning },
                { "the installed program opened by hand is left as it is", PlaceOnItself },
                { "a failed replacement puts the old program back", PlaceRestoresOldProgram },
                { "run mode starts the launcher hidden and returns its exit code", RunAgent },
                { "run mode without a launcher fails", RunAgentMissingLauncher },
                { "the file properties and the window show the one name", OneName },
            };
            foreach (var test in tests)
            {
                try { test.Value(); Console.WriteLine("ok   " + test.Key); }
                catch (Exception error) { failed++; Console.WriteLine("FAIL " + test.Key + ": " + error.Message); }
            }
            Console.WriteLine(failed == 0 ? "all " + tests.Count + " passed" : failed + " of " + tests.Count + " failed");
            return failed == 0 ? 0 : 1;
        }

        static void Equal(object expected, object actual, string what)
        {
            if (!Equals(expected, actual)) throw new Exception(what + ": expected <" + expected + "> got <" + actual + ">");
        }

        static void True(bool condition, string what)
        {
            if (!condition) throw new Exception(what);
        }

        static PageStatus Page(string name)
        {
            return PageStatus.Parse(File.ReadAllText(Path.Combine(fixtures, name), Encoding.UTF8));
        }

        static string States(PageStatus status)
        {
            return string.Join(",", status.Steps.Select(step => step.Value));
        }

        static string Folder(string name)
        {
            var path = Path.Combine(scratch, name);
            Directory.CreateDirectory(path);
            return path;
        }

        static void OneName()
        {
            var assembly = typeof(Setup).Assembly;
            Equal("uniover", Setup.AppName, "name");
            Equal(Setup.AppName, ((AssemblyTitleAttribute)Attribute.GetCustomAttribute(assembly, typeof(AssemblyTitleAttribute))).Title, "title");
            Equal(Setup.AppName, ((AssemblyProductAttribute)Attribute.GetCustomAttribute(assembly, typeof(AssemblyProductAttribute))).Product, "product");
            using (var form = new InstallerForm(Folder("one-name"))) Equal(Setup.AppName, form.Text, "window title");
        }

        static void PairingPage()
        {
            var status = Page("pairing-page.html");
            Equal("Ligue este PC ao seu celular", status.Title, "title");
            Equal("ABCD-1234", status.Code, "code");
            Equal("info", status.Tone, "tone");
            Equal("done,now,todo,todo", States(status), "steps");
            Equal("Ligar ao seu celular", status.Steps[1].Key, "step label");
            True(status.Qr != null, "the QR was not decoded");
            var rows = File.ReadAllLines(Path.Combine(fixtures, "pairing-qr.txt")).Where(line => line.Length > 0).ToArray();
            Equal(rows.Length, status.Qr.GetLength(0), "QR size");
            for (int y = 0; y < rows.Length; y++)
                for (int x = 0; x < rows[y].Length; x++)
                    if ((rows[y][x] == '1') != status.Qr[y, x]) throw new Exception("QR differs at " + x + "," + y);
        }

        static void ScriptProgressPage()
        {
            var status = Page("script-progress.html");
            Equal("Conectando este PC", status.Title, "title");
            True(status.Message.Contains("também na tela de bloqueio"), "message not decoded: " + status.Message);
            Equal("done,now,todo,todo", States(status), "steps");
            True(status.Qr == null && status.Code == "", "no QR on a progress page");
        }

        static void ScriptFailedPage()
        {
            var status = Page("script-failed.html");
            Equal("A conexão não terminou", status.Title, "title");
            Equal("bad", status.Tone, "tone");
            Equal("done,done,fail,todo", States(status), "steps");
        }

        static void ScriptDonePage()
        {
            var status = Page("script-done.html");
            Equal("ok", status.Tone, "tone");
            Equal("done,done,done,done", States(status), "steps");
        }

        // Builds the window offscreen; nothing is installed. Screenshots fails when a page's code is not drawn.
        static void CodeWithoutQr()
        {
            var html = File.ReadAllText(Path.Combine(fixtures, "pairing-page.html"), Encoding.UTF8).Replace("class=\"qr\"", "class=\"qr-unknown\"");
            var status = PageStatus.Parse(html);
            True(status.Qr == null && status.Code == "ABCD-1234", "the page must have a code and no QR");
            var folder = Folder("code-only");
            var page = Path.Combine(folder, "code-only.html");
            File.WriteAllText(page, html, new UTF8Encoding(false));
            Equal(0, InstallerForm.Screenshots(new[] { "--screenshots", folder, page }), "code hidden");
        }

        static void UnknownQr()
        {
            True(PageStatus.DecodeQr("<svg width='370' height='370'><g transform='scale(10)'><path class='qrline' d='M4 4.5v7'/></g></svg>") == null, "v is not a segno run");
            True(PageStatus.DecodeQr("<svg width='370'><path d='M0 0h3'/></svg>") == null, "no qrline path");
        }

        static void Quoting()
        {
            Equal("\"C:\\Pasta com espaço\\x.ps1\"", Setup.Quote("C:\\Pasta com espaço\\x.ps1"), "spaces");
            Equal("\"C:\\Pasta\\\\\"", Setup.Quote("C:\\Pasta\\"), "trailing backslash");
            Equal("\"a\\\"b\"", Setup.Quote("a\"b"), "quote");
        }

        static void InstallArguments()
        {
            var line = Setup.InstallArguments("C:\\t\\i.ps1", "5c", "C:\\t\\agent.zip", "9f", new string('a', 40), "develop", "D:\\Meus Programas\\Uni'Over", false);
            True(line.StartsWith("-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command \""), line);
            True(line.Contains("ReadAllBytes('C:\\t\\i.ps1')") && line.Contains("-ne '5c'"), line);
            True(line.Contains(" -Package 'C:\\t\\agent.zip' -PackageSha256 '9f' -Commit " + new string('a', 40) + " -Ref develop -NoBrowser"), line);
            True(line.Contains(" -SecureDesktop off"), line);
            True(line.EndsWith(" -InstallDir 'D:\\Meus Programas\\Uni''Over'\""), line);
        }

        static void InstallArgumentsDefaultFolder()
        {
            var line = Setup.InstallArguments("i.ps1", "5c", "a.zip", "9f", new string('b', 40), "main", null, true);
            True(line.Contains(" -SecureDesktop on"), line);
            True(!line.Contains("-InstallDir"), line);
        }

        // The real command in the real PowerShell, with a stand-in script that records what it receives.
        static void OnlyEmbeddedInputs()
        {
            var folder = Folder("it's \u2019 $(1) ação");
            var script = Path.Combine(folder, "install-windows.ps1");
            var marker = Path.Combine(folder, "ran.txt");
            var text = "param($Package, $PackageSha256, $Commit, $Ref, [switch]$NoBrowser, $SecureDesktop, $InstallDir)\r\n" +
                "[IO.File]::WriteAllText($InstallDir, \"$Package|$PackageSha256|$NoBrowser\")\r\nexit 7\r\n";
            File.WriteAllText(script, text, Encoding.ASCII);
            var embedded = Setup.Sha256(new MemoryStream(Encoding.ASCII.GetBytes(text)));
            var line = Setup.InstallArguments(script, embedded, "a.zip", "9f", new string('c', 40), "main", marker, true);
            Equal(7, Run(line), "exit code of the script");
            Equal("a.zip|9f|True", File.ReadAllText(marker), "values");
            File.Delete(marker);
            File.AppendAllText(script, "# other\r\n");
            Equal(3, Run(line), "exit code of a changed script");
            True(!File.Exists(marker), "a changed script ran");
        }

        static int Run(string arguments)
        {
            using (var process = Process.Start(new ProcessStartInfo(Setup.PowerShell(), arguments) { UseShellExecute = false, CreateNoWindow = true }))
            {
                process.WaitForExit();
                return process.ExitCode;
            }
        }

        static void PageFile()
        {
            var anchor = Folder("anchor-page");
            Equal(Path.Combine(anchor, "web", "conectar.html"), Setup.PageFile(anchor), "default");
            var chosen = Folder("Pasta escolhida");
            File.WriteAllText(Path.Combine(anchor, "location.txt"), chosen + "\r\n", new UTF8Encoding(false));
            Equal(Path.Combine(chosen, "web", "conectar.html"), Setup.PageFile(anchor), "pointer");
            File.WriteAllText(Path.Combine(anchor, "location.txt"), Path.Combine(scratch, "gone"), new UTF8Encoding(false));
            Equal(Path.Combine(anchor, "web", "conectar.html"), Setup.PageFile(anchor), "missing folder");
        }

        static void Installed()
        {
            var anchor = Folder("anchor-installed");
            True(!Setup.IsInstalled(anchor), "empty anchor");
            Directory.CreateDirectory(Path.Combine(anchor, "app"));
            True(Setup.IsInstalled(anchor), "app in the anchor");
            var other = Folder("anchor-pointer");
            var chosen = Folder("chosen-installed");
            Directory.CreateDirectory(Path.Combine(chosen, "app"));
            File.WriteAllText(Path.Combine(other, "location.txt"), chosen, new UTF8Encoding(false));
            True(Setup.IsInstalled(other), "app in the chosen folder");
        }

        static void PlaceNew()
        {
            var source = Path.Combine(Folder("place-src"), "uniover (1).exe");
            File.WriteAllText(source, "new");
            var target = Path.Combine(scratch, "place-new", "uniover.exe");
            Setup.PlaceExecutable(source, target);
            Equal("new", File.ReadAllText(target), "copied");
            True(!File.Exists(target + ".new"), "no leftover");
        }

        static void PlaceOverRunning()
        {
            var source = Path.Combine(Folder("place-src2"), "uniover.exe");
            File.WriteAllText(source, "new");
            var target = Path.Combine(Folder("place-running"), "uniover.exe");
            File.WriteAllText(target, "old");
            // A running program can be renamed but not overwritten: the same sharing as an open image.
            using (new FileStream(target, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
            {
                Setup.PlaceExecutable(source, target);
            }
            Equal("new", File.ReadAllText(target), "replaced");
            Equal("old", File.ReadAllText(target + ".old"), "moved aside");
        }

        static void PlaceOnItself()
        {
            var target = Path.Combine(Folder("place-itself"), "uniover.exe");
            File.WriteAllText(target, "installed");
            // The installed program opened by hand is both the source and the target, and it is running.
            using (new FileStream(target, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
            {
                Setup.PlaceExecutable(target, target);
            }
            Equal("installed", File.ReadAllText(target), "untouched");
            True(!File.Exists(target + ".old"), "moved aside");
            True(!File.Exists(target + ".new"), "copied over itself");
        }

        static void PlaceRestoresOldProgram()
        {
            var source = Path.Combine(Folder("place-src3"), "uniover.exe");
            File.WriteAllText(source, "new");
            var target = Path.Combine(Folder("place-blocked"), "uniover.exe");
            File.WriteAllText(target, "old");
            bool failed = false;
            using (new FileStream(target, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
            {
                try
                {
                    Setup.PlaceExecutable(source, target, delegate(string from, string to)
                    {
                        if (from == target + ".new") throw new IOException("blocked");
                        File.Move(from, to);
                    });
                }
                catch (IOException error) { failed = error.Message == "blocked"; }
            }
            True(failed, "the failure of the second move must reach the caller");
            True(File.Exists(target), "no program was left in place");
            Equal("old", File.ReadAllText(target), "restored");
        }

        static void RunAgent()
        {
            var anchor = Folder("run anchor");
            var marker = Path.Combine(anchor, "started.txt");
            File.WriteAllText(Path.Combine(anchor, "launcher.ps1"), "Set-Content -LiteralPath (Join-Path $PSScriptRoot 'started.txt') -Value 'yes'\r\nexit 7\r\n", Encoding.ASCII);
            Equal(7, Setup.RunAgent(anchor), "exit code");
            True(File.Exists(marker), "the launcher did not run");
        }

        static void RunAgentMissingLauncher()
        {
            True(Setup.RunAgent(Folder("run-empty")) != 0, "missing launcher must fail");
        }
    }
}
