using System.Net;
using System.Text.RegularExpressions;
using AwesomeAssertions;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Edge;

/// <summary>
/// A prévia de um link (título, frase e imagem) sai do servidor, por uma tabela fixa: nada do pedido (caminho, consulta,
/// host) entra nela, e sem endereço público na configuração as tags que precisam dele ficam de fora.
/// </summary>
public sealed class PwaLinkPreviewTests(PwaLinkPreviewTests.Site site) : IClassFixture<PwaLinkPreviewTests.Site>
{
    private const string Origin = "https://uniover.example.test";
    private static readonly byte[] Png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

    /// <summary>Um site só para a classe: nenhum teste o altera.</summary>
    public sealed class Site : IDisposable
    {
        private readonly string _webRoot = Path.Combine(Path.GetTempPath(), "uniover-preview-" + Guid.NewGuid().ToString("N"));

        public Site()
        {
            var previews = Directory.CreateDirectory(Path.Combine(_webRoot, "previews")).FullName;
            File.WriteAllText(
                Path.Combine(_webRoot, "index.html"),
                "<!doctype html><html lang=\"pt-BR\"><head><meta name=\"csp-nonce\" content=\"__CSP_NONCE__\"><!--uniover:manifest--></head><body></body></html>");
            foreach (var name in new[] { "home", "tv", "pc", "treino", "compras", "videos" })
            {
                File.WriteAllBytes(Path.Combine(previews, name + "-0123abcdef.PNG"), Png);
            }

            // Fora do formato que o script grava: nunca vai para o HTML.
            File.WriteAllBytes(Path.Combine(previews, "tv-rascunho.PNG"), Png);
            Factory = WithAddress(Origin);
        }

        public EdgeFactory Factory { get; }

        public EdgeFactory WithAddress(string? address) => new(
            "Production",
            new Dictionary<string, string?>
            {
                ["ConnectionStrings:Default"] = "Host=h;Database=d;Username=u;Password=p",
                ["Modules:Identity:RecoveryEmail:AppBaseUrl"] = address,
            },
            webRoot: _webRoot);

        public void Dispose()
        {
            Factory.Dispose();
            Directory.Delete(_webRoot, recursive: true);
        }
    }

    private static async Task<string> Head(EdgeFactory factory, string path)
    {
        using var client = factory.CreateClient();
        return await client.GetStringAsync(path, TestContext.Current.CancellationToken);
    }

    private static string? Tag(string html, string name)
    {
        var matches = Regex.Matches(html, $"<meta (?:name|property)=\"{Regex.Escape(name)}\" content=\"([^\"]*)\">");
        matches.Count.Should().BeLessThanOrEqualTo(1, name);
        return matches.Count == 0 ? null : WebUtility.HtmlDecode(matches[0].Groups[1].Value);
    }

    [Theory]
    [InlineData("/", "UniOver", "/", "home")]
    [InlineData("/index.html", "UniOver", "/", "home")]
    [InlineData("/rota-desconhecida", "UniOver", "/", "home")]
    [InlineData("/tvs", "UniOver", "/", "home")]
    [InlineData("/tv", "TV no UniOver", "/tv", "tv")]
    [InlineData("/TV/livre", "TV no UniOver", "/tv", "tv")]
    [InlineData("/tv/convite", "Alguém compartilhou uma TV com você", "/tv/convite", "tv")]
    [InlineData("/pc/convite", "Alguém compartilhou um PC com você", "/pc/convite", "pc")]
    [InlineData("/pc/arquivos", "PC no UniOver", "/pc", "pc")]
    [InlineData("/treino/rotinas/abc", "Treino no UniOver", "/treino", "treino")]
    [InlineData("/compras/lista", "Compras no UniOver", "/compras", "compras")]
    [InlineData("/compras/convite", "Convite para as Compras", "/compras/convite", "compras")]
    [InlineData("/videos", "Vídeos no UniOver", "/videos", "videos")]
    [InlineData("/instalar/", "Instale o UniOver", "/instalar", "home")]
    [InlineData("/conectar", "Conecte o Seu PC", "/conectar", "pc")]
    [InlineData("/convite", "Convite para o UniOver", "/convite", "home")]
    [InlineData("/entrar/qr", "Entrar no UniOver", "/entrar", "home")]
    public async Task EveryAddress_SaysWhatItIs(string path, string title, string route, string picture)
    {
        var html = await Head(site.Factory, path);

        Tag(html, "og:title").Should().Be(title);
        Tag(html, "description").Should().NotBeNullOrWhiteSpace().And.Be(Tag(html, "og:description"));
        Tag(html, "og:type").Should().Be("website");
        Tag(html, "og:site_name").Should().Be("UniOver");
        Tag(html, "og:locale").Should().Be("pt_BR");
        Tag(html, "og:url").Should().Be(Origin + route);
        Tag(html, "og:image").Should().Be($"{Origin}/previews/{picture}-0123abcdef.PNG");
        Tag(html, "og:image:width").Should().Be("1200");
        Tag(html, "og:image:height").Should().Be("630");
        Tag(html, "og:image:alt").Should().NotBeNullOrWhiteSpace();
        Tag(html, "twitter:card").Should().Be("summary_large_image");
        html.Should().Contain("rel=\"manifest\"").And.NotContain("rascunho");
    }

    [Theory]
    [InlineData("/convite/SEGREDO123?m=SEGREDO123&nome=SEGREDO123")]
    [InlineData("/tv/convite/SEGREDO123?token=SEGREDO123")]
    [InlineData("/pc/convite?token=SEGREDO123")]
    [InlineData("/compras/convite?token=SEGREDO123")]
    [InlineData("/SEGREDO123")]
    public async Task NothingOfTheRequest_EntersThePreview(string path)
    {
        using var client = site.Factory.CreateClient();
        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        request.Headers.Host = "segredo123.example.test";

        var response = await client.SendAsync(request, TestContext.Current.CancellationToken);
        var html = await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);

        Tag(html, "og:url").Should().StartWith(Origin + "/");
        html.Should().NotContainEquivalentOf("segredo123");
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("uniover.example.test")]
    [InlineData("http://uniover.example.test")]
    public async Task WithoutAPublicAddress_TheTagsThatNeedItAreLeftOut(string? address)
    {
        await using var factory = site.WithAddress(address);

        var html = await Head(factory, "/tv");

        Tag(html, "og:title").Should().Be("TV no UniOver");
        Tag(html, "twitter:card").Should().Be("summary_large_image");
        html.Should().NotContain("og:url").And.NotContain("og:image");
    }

    [Fact]
    public async Task TheAddress_KeepsOnlyTheOrigin()
    {
        await using var factory = site.WithAddress("https://pessoa:chave@uniover.example.test/app/?a=1#b");

        var html = await Head(factory, "/pc");

        Tag(html, "og:url").Should().Be(Origin + "/pc");
        html.Should().NotContain("chave");
    }

    [Fact]
    public async Task ThePicture_IsServedAsAPng_WithTheCacheOfTheIcons()
    {
        using var client = site.Factory.CreateClient();

        var response = await client.GetAsync("/previews/tv-0123abcdef.PNG", TestContext.Current.CancellationToken);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Content.Headers.ContentType?.MediaType.Should().Be("image/png");
        response.Headers.CacheControl.Should().BeNull();
    }
}
