using System;
using System.Collections.Generic;
using System.Globalization;
using System.Net;
using System.Text.RegularExpressions;

namespace UniOver.Installer
{
    // What the connection page (web\conectar.html) says right now. Both writers of that page, install-windows.ps1
    // (Write-Page) and the agent (adapters/pairing_page.py), use the same markup; the window reads it instead of a browser.
    public sealed class PageStatus
    {
        public string Title = "";
        public string Message = "";
        public string Tone = "info";
        public readonly List<KeyValuePair<string, string>> Steps = new List<KeyValuePair<string, string>>();
        public string Code = "";
        public bool[,] Qr;

        const RegexOptions Options = RegexOptions.Singleline | RegexOptions.CultureInvariant;

        public static PageStatus Parse(string html)
        {
            var status = new PageStatus();
            if (string.IsNullOrEmpty(html)) return status;
            status.Title = Text(Regex.Match(html, "<h1 id=\"title\">(.*?)</h1>", Options));
            var lead = Regex.Match(html, "<p class=\"lead(?: (\\w+))?\" role=\"status\">(.*?)</p>", Options);
            if (lead.Success)
            {
                status.Message = Clean(lead.Groups[2].Value);
                if (lead.Groups[1].Success) status.Tone = lead.Groups[1].Value;
            }
            foreach (Match step in Regex.Matches(html, "<li class=\"(done|now|todo|fail)\"><span class=\"mark\"[^>]*></span><span>(.*?)</span>", Options))
            {
                status.Steps.Add(new KeyValuePair<string, string>(Clean(step.Groups[2].Value), step.Groups[1].Value));
            }
            status.Code = Text(Regex.Match(html, "<p class=\"code\">(.*?)</p>", Options));
            var image = Regex.Match(html, "<div class=\"qr\"><img src=\"data:image/svg\\+xml[^,\"]*,([^\"]+)\"", Options);
            if (image.Success) status.Qr = DecodeQr(Uri.UnescapeDataString(image.Groups[1].Value));
            return status;
        }

        // The QR drawn by segno: one stroked path of horizontal runs ("M4 4.5h7m2 0h1m-29 1h1..."), one unit per module,
        // quiet zone included. Anything else returns null and the window shows only the code.
        public static bool[,] DecodeQr(string svg)
        {
            var width = Regex.Match(svg, "width=['\"](\\d+)['\"]", Options);
            var scale = Regex.Match(svg, "scale\\((\\d+)\\)", Options);
            var path = Regex.Match(svg, "class=['\"]qrline['\"][^>]*?\\sd=['\"]([^'\"]+)['\"]", Options);
            if (!width.Success || !scale.Success || !path.Success) return null;
            int size = int.Parse(width.Groups[1].Value, CultureInfo.InvariantCulture) / Math.Max(1, int.Parse(scale.Groups[1].Value, CultureInfo.InvariantCulture));
            if (size < 21 || size > 200) return null;
            var modules = new bool[size, size];
            double x = 0, y = 0;
            foreach (Match command in Regex.Matches(path.Groups[1].Value, "([A-Za-z])([^A-Za-z]*)", Options))
            {
                var numbers = new List<double>();
                foreach (Match number in Regex.Matches(command.Groups[2].Value, "-?\\d+(?:\\.\\d+)?"))
                {
                    numbers.Add(double.Parse(number.Value, CultureInfo.InvariantCulture));
                }
                string op = command.Groups[1].Value;
                if ((op == "M" || op == "m") && numbers.Count == 2)
                {
                    x = op == "M" ? numbers[0] : x + numbers[0];
                    y = op == "M" ? numbers[1] : y + numbers[1];
                }
                else if (op == "h" && numbers.Count == 1 && numbers[0] > 0)
                {
                    int row = (int)Math.Floor(y), from = (int)Math.Round(x), to = (int)Math.Round(x + numbers[0]);
                    if (row < 0 || row >= size || from < 0 || to > size) return null;
                    for (int column = from; column < to; column++) modules[row, column] = true;
                    x += numbers[0];
                }
                else return null;
            }
            return modules;
        }

        static string Text(Match match)
        {
            return match.Success ? Clean(match.Groups[1].Value) : "";
        }

        static string Clean(string fragment)
        {
            return WebUtility.HtmlDecode(Regex.Replace(fragment, "<[^>]*>", "")).Trim();
        }
    }
}
