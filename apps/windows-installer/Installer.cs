using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle(UniOver.Installer.Setup.AppName)]
[assembly: AssemblyProduct(UniOver.Installer.Setup.AppName)]
[assembly: AssemblyCompany("UniOver")]
[assembly: AssemblyDescription(UniOver.Installer.Setup.AppName)]

namespace UniOver.Installer
{
    static class Program
    {
        [DllImport("user32.dll")]
        static extern bool SetProcessDPIAware();

        [STAThread]
        static int Main(string[] args)
        {
            if (args.Length == 1 && args[0] == "--run") return Setup.RunAgent(Path.GetDirectoryName(Application.ExecutablePath));
            if (args.Length == 2 && args[0] == "--check") return Check(args[1]);
            try { SetProcessDPIAware(); } catch (EntryPointNotFoundException) { }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            if (args.Length >= 2 && args[0] == "--screenshots") return InstallerForm.Screenshots(args);
            bool first;
            using (new Mutex(true, "Local\\UniOverInstaller", out first))
            {
                if (first) Application.Run(new InstallerForm(Setup.Anchor()));
            }
            return 0;
        }

        // Smoke check for the release job: every embedded part is present and non-empty.
        static int Check(string report)
        {
            var lines = new List<string> { "version=" + BuildInfo.Version, "commit=" + BuildInfo.Commit, "channel=" + BuildInfo.Channel };
            int missing = 0;
            foreach (var name in new[] { "install-windows.ps1", "agent.zip", "uniover.ico" })
            {
                using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
                {
                    long size = stream == null ? 0 : stream.Length;
                    if (size == 0) missing++;
                    lines.Add(name + "=" + size);
                }
            }
            File.WriteAllLines(report, lines.ToArray());
            return missing == 0 ? 0 : 1;
        }
    }

    sealed class InstallerForm : Form
    {
        static readonly Color Green = Color.FromArgb(0x3B, 0x6B, 0x4B), Ink = Color.FromArgb(0x17, 0x20, 0x1A);
        static readonly Color Muted = Color.FromArgb(0x5B, 0x6B, 0x60), Bad = Color.FromArgb(0xB3, 0x26, 0x1E);
        const int ContentWidth = 396;
        // How often the window reads the connection page while the installer runs.
        const int PollMilliseconds = 700;

        readonly string anchor;
        readonly bool update;
        readonly Label title, message, permission, lockNote, folder, code;
        readonly StepList checklist, steps;
        readonly CheckBox lockScreen;
        readonly LinkLabel folderLink;
        readonly PictureBox qr;
        readonly ProgressBar bar;
        readonly Button primary;
        readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
        Process installer;
        bool started, running;
        DateTime startedUtc;
        string installDir, work, lastHtml;
        PageStatus last;

        public InstallerForm(string anchor)
        {
            this.anchor = anchor;
            update = Setup.IsInstalled(anchor);
            SuspendLayout();
            AutoScaleDimensions = new SizeF(96f, 96f);
            AutoScaleMode = AutoScaleMode.Dpi;
            Text = Setup.AppName;
            Icon = LoadIcon(32);
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.White;
            ForeColor = Ink;
            Font = new Font("Segoe UI", 10f);
            ClientSize = new Size(460, 660);
            var page = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown, WrapContents = false, Padding = new Padding(32, 28, 32, 20) };
            var brand = new FlowLayoutPanel { AutoSize = true, Margin = new Padding(0, 0, 0, 14) };
            brand.Controls.Add(new PictureBox { Image = Logo(), Size = new Size(32, 32), Margin = new Padding(0, 0, 10, 0) });
            brand.Controls.Add(new Label { Text = "UniOver", AutoSize = true, Font = new Font("Segoe UI Semibold", 13f), Margin = new Padding(0, 4, 0, 0) });
            title = NewLabel(new Font("Segoe UI Semibold", 16f), Ink, 6);
            message = NewLabel(Font, Muted, 14);
            checklist = new StepList { Width = ContentWidth, Margin = new Padding(0, 0, 0, 10) };
            permission = NewLabel(new Font("Segoe UI", 9f), Muted, 10);
            lockScreen = new CheckBox { Text = "Controle também na tela de bloqueio", Checked = true, AutoSize = true, Margin = new Padding(0, 0, 0, 2) };
            lockNote = NewLabel(new Font("Segoe UI", 9f), Muted, 10);
            folderLink = new LinkLabel { Text = "Escolher outra pasta", AutoSize = true, LinkColor = Green, Margin = new Padding(0, 0, 0, 2) };
            folderLink.LinkClicked += delegate { ChooseFolder(); };
            folder = NewLabel(new Font("Segoe UI", 9f), Muted, 10);
            steps = new StepList { Width = ContentWidth, Margin = new Padding(0, 4, 0, 10) };
            qr = new PictureBox { Size = new Size(220, 220), SizeMode = PictureBoxSizeMode.Zoom, Margin = new Padding((ContentWidth - 220) / 2, 0, 0, 4) };
            code = NewLabel(new Font("Consolas", 15f, FontStyle.Bold), Ink, 12);
            code.TextAlign = ContentAlignment.MiddleCenter;
            code.MinimumSize = new Size(ContentWidth, 0);
            bar = new ProgressBar { Style = ProgressBarStyle.Marquee, Width = ContentWidth, Height = 6, Margin = new Padding(0, 4, 0, 14) };
            primary = new Button { Width = ContentWidth, Height = 44, FlatStyle = FlatStyle.Flat, BackColor = Green, ForeColor = Color.White, Font = new Font("Segoe UI Semibold", 11f), Margin = new Padding(0, 8, 0, 0) };
            primary.FlatAppearance.BorderSize = 0;
            primary.Click += delegate { if (!started) Start(); else Close(); };
            page.Controls.AddRange(new Control[] { brand, title, message, checklist, permission, lockScreen, lockNote, folderLink, folder, steps, qr, code, bar, primary });
            Controls.Add(page);
            timer.Interval = PollMilliseconds;
            timer.Tick += delegate { Poll(); };
            ShowWelcome();
            ResumeLayout(false);
            PerformLayout();
        }

        static Label NewLabel(Font font, Color color, int bottom)
        {
            return new Label { AutoSize = true, MaximumSize = new Size(ContentWidth, 0), Font = font, ForeColor = color, Margin = new Padding(0, 0, 0, bottom) };
        }

        static Icon LoadIcon(int size)
        {
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("uniover.ico"))
            {
                return stream == null ? SystemIcons.Application : new Icon(stream, size, size);
            }
        }

        // The 64-pixel frame of the icon is uncompressed, so Icon.ToBitmap draws it with its transparent corners.
        static Bitmap Logo()
        {
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("uniover.ico"))
            using (var icon = new Icon(stream, 64, 64))
            using (var image = icon.ToBitmap()) return new Bitmap(image, 32, 32);
        }

        void ShowWelcome()
        {
            title.Text = update ? "Atualizar o UniOver" : "Vamos preparar este PC";
            message.Text = update
                ? "O pareamento, a TV, o início com o Windows e as configurações continuam como estão."
                : "Assim você usa o computador e a TV pelo celular.";
            checklist.SetItems(new[] { "Instala só para a sua conta do Windows", "Procura a TV na rede de casa", "Inicia com o Windows e se atualiza sozinho", "Na tomada, o PC não entra em suspensão" }, "item");
            permission.Text = "O Windows vai pedir permissão de administrador para ajustar energia, rede e firewall. Recusar não impede o resto de funcionar.";
            lockNote.Text = "Depois do QR, o Windows pede mais uma permissão para isso. Pode desmarcar; o resto funciona do mesmo jeito.";
            folderLink.Visible = folder.Visible = !update;
            folder.Text = "Pasta: " + anchor;
            steps.Visible = qr.Visible = code.Visible = bar.Visible = false;
            primary.Text = update ? "Atualizar" : "Instalar";
        }

        void ChooseFolder()
        {
            using (var dialog = new FolderBrowserDialog { Description = "Onde guardar o UniOver", ShowNewFolderButton = true })
            {
                if (dialog.ShowDialog(this) != DialogResult.OK) return;
                installDir = dialog.SelectedPath;
                folder.Text = "Pasta: " + installDir;
            }
        }

        void Start()
        {
            started = running = true;
            ShowProgressLayout();
            Show(new PageStatus { Title = "Conectando este PC", Message = "Aceite o aviso do Windows que vai aparecer." });
            try
            {
                work = Path.Combine(Path.GetTempPath(), "UniOver-Instalador-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(work);
                var script = Extract("install-windows.ps1");
                var package = Extract("agent.zip");
                try { Setup.PlaceExecutable(Application.ExecutablePath, Path.Combine(anchor, Setup.ProgramName)); }
                catch (Exception error) { Trace.WriteLine("uniover.exe not placed: " + error.Message); }
                var start = new ProcessStartInfo(Setup.PowerShell(), Setup.InstallArguments(script, Embedded("install-windows.ps1"), package, Embedded("agent.zip"), BuildInfo.Commit, BuildInfo.Channel, installDir, lockScreen.Checked));
                start.UseShellExecute = false;
                start.CreateNoWindow = true;
                startedUtc = DateTime.UtcNow;
                installer = Process.Start(start);
                timer.Start();
            }
            catch (Exception error)
            {
                running = false;
                Show(new PageStatus { Title = "A instalação não começou", Message = error.Message, Tone = "bad" });
                Finish();
            }
        }

        string Extract(string name)
        {
            var path = Path.Combine(work, name);
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
            using (var file = File.Create(path))
            {
                stream.CopyTo(file);
            }
            return path;
        }

        // The SHA-256 of a part, from the copy inside this program and never from the extracted file.
        static string Embedded(string name)
        {
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name)) return Setup.Sha256(stream);
        }

        void Poll()
        {
            bool exited = installer.HasExited;
            var html = ReadPage();
            if (html != null && html != lastHtml)
            {
                lastHtml = html;
                Show(PageStatus.Parse(html));
            }
            if (!exited) return;
            running = false;
            timer.Stop();
            if (installer.ExitCode != 0 && (last == null || last.Tone != "bad"))
            {
                Show(new PageStatus { Title = "A instalação não terminou", Message = "Os detalhes ficaram no arquivo instalacao.log, na pasta logs do UniOver.", Tone = "bad" });
            }
            Finish();
        }

        string ReadPage()
        {
            try
            {
                var file = new FileInfo(Setup.PageFile(anchor));
                // A page left by an earlier run is not this run's progress.
                if (!file.Exists || file.LastWriteTimeUtc < startedUtc.AddSeconds(-2)) return null;
                using (var stream = new FileStream(file.FullName, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                using (var reader = new StreamReader(stream, Encoding.UTF8))
                {
                    return reader.ReadToEnd();
                }
            }
            catch (IOException) { return null; }
            catch (UnauthorizedAccessException) { return null; }
        }

        void Show(PageStatus status)
        {
            if (status.Title.Length == 0 && status.Message.Length == 0) return;
            last = status;
            title.Text = status.Title;
            message.Text = status.Message;
            message.ForeColor = status.Tone == "bad" ? Bad : status.Tone == "ok" ? Green : Muted;
            if (status.Steps.Count > 0) steps.SetSteps(status.Steps);
            bool hasQr = status.Qr != null;
            if (hasQr)
            {
                if (qr.Image != null) qr.Image.Dispose();
                qr.Image = Draw(status.Qr);
            }
            qr.Visible = hasQr;
            code.Text = status.Code;
            // Without a QR the typed code is the only way left to pair.
            code.Visible = status.Code.Length > 0;
            bar.Visible = !hasQr && running;
        }

        void Finish()
        {
            bar.Visible = qr.Visible = code.Visible = false;
            primary.Text = "Concluir";
            primary.Visible = true;
            try
            {
                foreach (var name in new[] { "install-windows.ps1", "agent.zip" }) File.Delete(Path.Combine(work, name));
                Directory.Delete(work, false);
            }
            catch (Exception) { }
            Activate();
        }

        static Bitmap Draw(bool[,] modules)
        {
            const int scale = 6;
            int size = modules.GetLength(0);
            var image = new Bitmap(size * scale, size * scale);
            using (var g = Graphics.FromImage(image))
            using (var ink = new SolidBrush(Ink))
            {
                g.Clear(Color.White);
                for (int y = 0; y < size; y++)
                    for (int x = 0; x < size; x++)
                        if (modules[y, x]) g.FillRectangle(ink, x * scale, y * scale, scale, scale);
            }
            return image;
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (running && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                MessageBox.Show(this, "A instalação ainda está em andamento. A janela pode ser fechada quando ela terminar.", Setup.AppName, MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            base.OnFormClosing(e);
        }

        // Smoke test of the window: the welcome screen and each given connection page drawn to PNG files, offscreen.
        public static int Screenshots(string[] args)
        {
            var form = new InstallerForm(Path.Combine(Path.GetTempPath(), "UniOver-screens-" + Guid.NewGuid().ToString("N")));
            form.StartPosition = FormStartPosition.Manual;
            form.Location = new Point(-20000, -20000);
            form.ShowInTaskbar = false;
            form.Show();
            Directory.CreateDirectory(args[1]);
            Save(form, Path.Combine(args[1], "welcome.png"));
            form.ShowProgressLayout();
            for (int i = 2; i < args.Length; i++)
            {
                form.Show(PageStatus.Parse(File.ReadAllText(args[i], Encoding.UTF8)));
                Save(form, Path.Combine(args[1], Path.GetFileNameWithoutExtension(args[i]) + ".png"));
                if (form.code.Text.Length > 0 && !HasInk(form.code)) return 1;
            }
            form.Close();
            return 0;
        }

        static bool HasInk(Control control)
        {
            if (!control.Visible || control.Width == 0 || control.Height == 0) return false;
            var parent = control.Parent;
            using (var image = new Bitmap(parent.Width, parent.Height))
            {
                parent.DrawToBitmap(image, new Rectangle(Point.Empty, parent.Size));
                var area = Rectangle.Intersect(control.Bounds, new Rectangle(Point.Empty, parent.Size));
                for (int y = area.Top; y < area.Bottom; y++)
                    for (int x = area.Left; x < area.Right; x++)
                        if (image.GetPixel(x, y).GetBrightness() < 0.4f) return true;
            }
            return false;
        }

        void ShowProgressLayout()
        {
            checklist.Visible = permission.Visible = lockScreen.Visible = lockNote.Visible = folderLink.Visible = folder.Visible = primary.Visible = false;
            steps.Visible = bar.Visible = true;
        }

        static void Save(Form form, string path)
        {
            Application.DoEvents();
            using (var image = new Bitmap(form.Width, form.Height))
            {
                form.DrawToBitmap(image, new Rectangle(Point.Empty, form.Size));
                image.Save(path, System.Drawing.Imaging.ImageFormat.Png);
            }
        }
    }

    // A vertical list with a drawn mark per line: the install steps (done, now, todo, fail) or a plain checklist (item).
    sealed class StepList : Control
    {
        readonly List<KeyValuePair<string, string>> items = new List<KeyValuePair<string, string>>();

        public StepList()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            BackColor = Color.White;
        }

        public void SetItems(IEnumerable<string> lines, string state)
        {
            var list = new List<KeyValuePair<string, string>>();
            foreach (var line in lines) list.Add(new KeyValuePair<string, string>(line, state));
            SetSteps(list);
        }

        public void SetSteps(IList<KeyValuePair<string, string>> steps)
        {
            items.Clear();
            items.AddRange(steps);
            Height = Math.Max(1, items.Count) * (Font.Height + 12);
            Invalidate();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            int row = Font.Height + 12, size = Font.Height - 2;
            // Marks are drawn on a 16-unit grid scaled to the font, so they keep their shape at any DPI.
            float k = size / 16f;
            for (int i = 0; i < items.Count; i++)
            {
                string state = items[i].Value;
                float x = 1, y = i * row + (row - size) / 2;
                Func<float, float, PointF> at = (px, py) => new PointF(x + px * k, y + py * k);
                var color = state == "fail" ? Color.FromArgb(0xB3, 0x26, 0x1E) : state == "todo" ? Color.FromArgb(0xB8, 0xC2, 0xBB) : Color.FromArgb(0x3B, 0x6B, 0x4B);
                using (var pen = new Pen(color, 2f * k))
                using (var fill = new SolidBrush(color))
                using (var white = new Pen(Color.White, 2f * k))
                {
                    if (state == "item") g.FillEllipse(fill, x + 4 * k, y + 4 * k, 8 * k, 8 * k);
                    else if (state == "done" || state == "fail") g.FillEllipse(fill, x, y, size, size);
                    else g.DrawEllipse(pen, x + k, y + k, size - 2 * k, size - 2 * k);
                    if (state == "now") g.FillEllipse(fill, x + 5 * k, y + 5 * k, 6 * k, 6 * k);
                    if (state == "done") g.DrawLines(white, new[] { at(4, 8), at(7, 11), at(12, 5) });
                    if (state == "fail")
                    {
                        g.DrawLine(white, at(5, 5), at(11, 11));
                        g.DrawLine(white, at(11, 5), at(5, 11));
                    }
                }
                var textColor = state == "todo" ? Color.FromArgb(0x5B, 0x6B, 0x60) : Color.FromArgb(0x17, 0x20, 0x1A);
                var font = state == "now" ? new Font(Font, FontStyle.Bold) : Font;
                TextRenderer.DrawText(g, items[i].Key, font, new Rectangle(size + 12, i * row, Width - size - 12, row), textColor, TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
                if (font != Font) font.Dispose();
            }
        }
    }
}
