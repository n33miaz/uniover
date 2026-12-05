using System.Text.RegularExpressions;
using AwesomeAssertions;

namespace UniOver.ArchitectureTests;

/// <summary>
/// The alert issues opened by the workflows are public, so their text is in English. The Portuguese titles remain only as
/// <c>legacy_title</c>, so an issue opened before the translation is still commented on and closed instead of duplicated.
/// </summary>
public class WorkflowAlertTextTests
{
    [Theory]
    [InlineData("nightly.yml", new[] { "Nightly run failed" }, new[] { "Rodada noturna falhou" })]
    [InlineData("deploy.yml", new[] { "Deploy failed", "Deploy alert drill" }, new[] { "Publicação falhou", "Ensaio do alerta de publicação" })]
    public void AlertTitles_AreEnglish_AndTheOldOnesAreOnlySearchedFor(string file, string[] titles, string[] legacy)
    {
        var text = Workflow(file);

        Values(text, """(?<![\w])title="(?<value>[^"$]*)\x22""").Should().Equal(titles);
        Values(text, """(?<![\w])legacy_title="(?<value>[^"$]*)\x22""").Should().Equal(legacy);
        text.Should().Contain("""jq -r --arg title "$title" --arg legacy "$legacy_title" """)
            .And.Contain("map(select(.title == $title or .title == $legacy))");
    }

    [Theory]
    [InlineData("nightly.yml", 2)]
    [InlineData("deploy.yml", 2)]
    public void AlertBodiesAndComments_AreEnglish(string file, int expected)
    {
        var published = Values(Workflow(file), """(?:(?<![\w])body=|--body )"(?<value>[^\r\n]*)\x22""")
            .Where(value => value != "$body")
            .ToList();

        published.Should().HaveCountGreaterThanOrEqualTo(expected);
        published.Should().OnlyContain(value => value.All(char.IsAscii) && !PortugueseWords().IsMatch(value));
    }

    private static Regex PortugueseWords() => new(
        @"\b(rodada|noturna|falhou|ensaio|nada|foi|publicado|conclu\w*|sucesso|execu\w*|commit do|na branch)\b",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant,
        TimeSpan.FromSeconds(1));

    private static List<string> Values(string text, string pattern) =>
        Regex.Matches(text, pattern, RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1))
            .Select(match => match.Groups["value"].Value)
            .ToList();

    private static string Workflow(string file) =>
        File.ReadAllText(Path.GetFullPath(Path.Combine(ModuleDiscovery.ApiRoot, "..", "..", ".github", "workflows", file)));
}
