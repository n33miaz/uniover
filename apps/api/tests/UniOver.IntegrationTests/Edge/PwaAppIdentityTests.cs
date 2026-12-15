using System.Net;
using AwesomeAssertions;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Edge;

/// <summary>
/// O apple-touch-icon do HTML leva a versão do conteúdo (<c>?v=</c>) que o build grava em <c>app-identity.json</c>: um ícone
/// novo é uma URL nova, e é a URL que o iOS grava ao adicionar o app à tela de início. Sem o arquivo, ou com um valor
/// fora do formato, vale o endereço sem versão.
/// </summary>
public sealed class PwaAppIdentityTests : IAsyncLifetime
{
    private static readonly IReadOnlyDictionary<string, string?> Production = new Dictionary<string, string?>
    {
        ["ConnectionStrings:Default"] = "Host=h;Database=d;Username=u;Password=p",
    };

    private static readonly byte[] Png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

    private readonly string _webRoot = Path.Combine(Path.GetTempPath(), "uniover-identity-" + Guid.NewGuid().ToString("N"));
    private EdgeFactory _factory = null!;

    public ValueTask InitializeAsync()
    {
        Directory.CreateDirectory(Path.Combine(_webRoot, "pc"));
        Directory.CreateDirectory(Path.Combine(_webRoot, "tv"));
        File.WriteAllText(
            Path.Combine(_webRoot, "index.html"),
            "<!doctype html><html lang=\"pt-BR\"><head><meta name=\"csp-nonce\" content=\"__CSP_NONCE__\"><!--uniover:manifest--></head><body></body></html>");
        File.WriteAllBytes(Path.Combine(_webRoot, "apple-touch-icon.png"), Png);
        File.WriteAllBytes(Path.Combine(_webRoot, "pc", "apple-touch-icon.png"), Png);
        File.WriteAllText(
            Path.Combine(_webRoot, "app-identity.json"),
            """
            {
              "root": { "manifest": "/manifest.webmanifest", "appleTouchIcon": "/apple-touch-icon.png?v=0123abcdef", "identity": "a" },
              "pc": { "manifest": "/pc/manifest.webmanifest", "appleTouchIcon": "/pc/apple-touch-icon.png?v=89c968549b", "identity": "b" },
              "tv": { "manifest": "/tv/manifest.webmanifest", "appleTouchIcon": "\"><script>x</script>", "identity": "c" }
            }
            """);
        _factory = new EdgeFactory("Production", Production, webRoot: _webRoot);
        return ValueTask.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        await _factory.DisposeAsync();
        Directory.Delete(_webRoot, recursive: true);
    }

    [Theory]
    [InlineData("/pc", "href=\"/pc/apple-touch-icon.png?v=89c968549b\"")]
    [InlineData("/PC/controle", "href=\"/pc/apple-touch-icon.png?v=89c968549b\"")]
    [InlineData("/", "href=\"/apple-touch-icon.png?v=0123abcdef\"")]
    [InlineData("/outro/lugar", "href=\"/apple-touch-icon.png?v=0123abcdef\"")]
    // Valor fora do formato no arquivo: nunca vai para o HTML, vale o endereço sem versão.
    [InlineData("/tv", "href=\"/tv/apple-touch-icon.png\"")]
    // Módulo sem entrada no arquivo: o endereço sem versão.
    [InlineData("/treino", "href=\"/treino/apple-touch-icon.png\"")]
    public async Task TouchIcon_CarriesTheContentVersion_FromAppIdentity(string path, string link)
    {
        using var client = _factory.CreateClient();

        var html = await client.GetStringAsync(path, TestContext.Current.CancellationToken);

        html.Should().Contain($"<link rel=\"apple-touch-icon\" {link}>");
        html.Should().NotContain("<script>x</script>");
    }

    [Theory]
    [InlineData("/pc/apple-touch-icon.png?v=89c968549b")]
    [InlineData("/apple-touch-icon.png?v=0123abcdef")]
    public async Task VersionedTouchIcon_IsServedAsThePng(string url)
    {
        using var client = _factory.CreateClient();

        var response = await client.GetAsync(url, TestContext.Current.CancellationToken);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Content.Headers.ContentType?.MediaType.Should().Be("image/png");
    }
}
