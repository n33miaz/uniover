using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using AwesomeAssertions;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Web;

/// <summary>
/// The Android app relies on <c>/.well-known/assetlinks.json</c> for App Links and for passkeys inside its WebView.
/// The web root holds the files the web build publishes from <c>apps/web/public/.well-known</c>.
/// </summary>
public sealed partial class AssetLinksTests : IAsyncLifetime
{
    private static readonly IReadOnlyDictionary<string, string?> Production = new Dictionary<string, string?>
    {
        ["ConnectionStrings:Default"] = "Host=h;Database=d;Username=u;Password=p",
    };

    private readonly string _webRoot = Path.Combine(Path.GetTempPath(), "uniover-assetlinks-" + Guid.NewGuid().ToString("N"));
    private EdgeFactory _factory = null!;

    public ValueTask InitializeAsync()
    {
        var published = Path.Combine(_webRoot, ".well-known");
        Directory.CreateDirectory(published);
        File.WriteAllText(
            Path.Combine(_webRoot, "index.html"),
            "<!doctype html><html lang=\"pt-BR\"><head><meta name=\"csp-nonce\" content=\"__CSP_NONCE__\"><!--uniover:manifest--></head><body></body></html>");
        var source = Path.Combine(RepositoryRoot(), "apps", "web", "public", ".well-known");
        foreach (var file in Directory.Exists(source) ? Directory.GetFiles(source) : [])
        {
            File.Copy(file, Path.Combine(published, Path.GetFileName(file)));
        }

        _factory = new EdgeFactory("Production", Production, webRoot: _webRoot);
        return ValueTask.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        await _factory.DisposeAsync();
        Directory.Delete(_webRoot, recursive: true);
    }

    [Fact]
    public async Task AssetLinks_AreServedAsJson_AndNameTheAndroidApp()
    {
        using var client = _factory.CreateClient(new() { AllowAutoRedirect = false });

        var response = await client.GetAsync("/.well-known/assetlinks.json", TestContext.Current.CancellationToken);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Content.Headers.ContentType?.MediaType.Should().Be("application/json");
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        var statement = document.RootElement.EnumerateArray().Should().ContainSingle().Subject;
        statement.GetProperty("relation").EnumerateArray().Select(relation => relation.GetString()).Should().BeEquivalentTo(
            "delegate_permission/common.handle_all_urls",
            "delegate_permission/common.get_login_creds");
        var target = statement.GetProperty("target");
        target.GetProperty("namespace").GetString().Should().Be("android_app");
        target.GetProperty("package_name").GetString().Should().Be("br.uniover.app");
        var fingerprint = target.GetProperty("sha256_cert_fingerprints").EnumerateArray().Should().ContainSingle().Subject.GetString();
        fingerprint.Should().HaveLength(95);
        Fingerprint().IsMatch(fingerprint!).Should().BeTrue();
    }

    [Theory]
    [InlineData("/.well-known/unknown.json")]
    [InlineData("/.well-known/unknown")]
    public async Task UnknownWellKnownPath_Returns404_NotTheIndex(string path)
    {
        using var client = _factory.CreateClient(new() { AllowAutoRedirect = false });

        var response = await client.GetAsync(path, TestContext.Current.CancellationToken);

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
        response.Content.Headers.ContentType?.MediaType.Should().NotBe("text/html");
    }

    [GeneratedRegex("^([0-9A-F]{2}:){31}[0-9A-F]{2}$", RegexOptions.CultureInvariant)]
    private static partial Regex Fingerprint();

    private static string RepositoryRoot()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            if (File.Exists(Path.Combine(dir.FullName, "modules.json")))
            {
                return dir.FullName;
            }
        }

        throw new InvalidOperationException("Repository root not found.");
    }
}
