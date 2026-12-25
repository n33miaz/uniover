using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.Primitives;

namespace UniOver.BuildingBlocks.Web;

public sealed class PwaOptions
{
    /// <summary>Slugs de módulo que têm manifest próprio (<c>/&lt;slug&gt;/manifest.webmanifest</c>).</summary>
    public List<string> Modules { get; set; } = [];
}

/// <summary>
/// Esconde o <c>index.html</c> cru do servidor de arquivos estáticos: ele contém marcadores que só o endpoint
/// do PWA sabe trocar. Entregar o arquivo cru deixaria o nonce literal no HTML e quebraria a CSP.
/// </summary>
internal sealed class IndexHidingFileProvider(IFileProvider inner) : IFileProvider
{
    public IFileInfo GetFileInfo(string subpath)
    {
        var normalized = (subpath ?? string.Empty).Trim('/');
        return string.Equals(normalized, PwaIndexRenderer.IndexFile, StringComparison.OrdinalIgnoreCase)
            ? new NotFoundFileInfo(PwaIndexRenderer.IndexFile)
            : inner.GetFileInfo(subpath!);
    }

    public IDirectoryContents GetDirectoryContents(string subpath) => inner.GetDirectoryContents(subpath);

    public IChangeToken Watch(string filter) => inner.Watch(filter);
}

/// <summary>Lê o <c>index.html</c> uma vez e troca os marcadores por requisição.</summary>
internal sealed partial class PwaIndexRenderer(
    IWebHostEnvironment environment, IOptions<PwaOptions> options, LinkPreviews previews)
{
    public const string IndexFile = "index.html";
    private const string NonceMarker = "__CSP_NONCE__";
    private const string ManifestMarker = "<!--uniover:manifest-->";
    private const string IdentityFile = "app-identity.json";

    private readonly Lazy<string?> _template = new(() => Load(environment));
    private readonly Lazy<Dictionary<string, string>> _touchIcons = new(() => LoadTouchIcons(environment));

    public bool IsAvailable => _template.Value is not null;

    public string Render(string nonce, PathString requestPath)
    {
        var html = _template.Value ?? throw new InvalidOperationException("index.html não encontrado em wwwroot.");

        // O slug vem da configuração (nunca do texto da requisição), então o HTML não carrega entrada do cliente.
        var slug = options.Value.Modules.FirstOrDefault(m =>
            requestPath.StartsWithSegments("/" + m, StringComparison.OrdinalIgnoreCase));
        var prefix = slug is null ? string.Empty : "/" + slug;
        // O ícone leva a versão do conteúdo gravada pelo build (app-identity.json): um ícone novo é uma URL nova.
        var touchIcon = _touchIcons.Value.TryGetValue(slug ?? "root", out var versioned)
            && versioned.StartsWith(prefix + "/apple-touch-icon.png?", StringComparison.Ordinal)
            ? versioned
            : $"{prefix}/apple-touch-icon.png";
        var manifest =
            $"""<link rel="manifest" href="{prefix}/manifest.webmanifest"><link rel="apple-touch-icon" href="{touchIcon}">""";

        // O desenho de abertura também sai do servidor: sem isto o HTML mostraria o da Início até o boot-skeleton.js
        // (deferido) rodar. A variante vem só de regras fixas sobre o caminho, nunca do texto da requisição. Com service
        // worker a navegação sai do "/" em cache (variante da Início) e o script corrige no cliente.
        var boot = $" data-boot=\"{BootVariants.For(requestPath.Value)}\"";
        var withNonce = html.Replace(NonceMarker, nonce, StringComparison.Ordinal);

        return HtmlOpening()
            .Replace(withNonce, match => match.Value + boot, 1)
            .Replace(ManifestMarker, manifest + previews.TagsFor(requestPath), StringComparison.Ordinal);
    }

    [GeneratedRegex(@"<html(?=[\s>])", RegexOptions.IgnoreCase)]
    private static partial Regex HtmlOpening();

    /// <summary>Só o formato que o build grava (<c>/pc/apple-touch-icon.png?v=89c968549b</c>) entra no HTML.</summary>
    [GeneratedRegex(@"^/(?:[a-z]+/)?apple-touch-icon\.png\?v=[0-9a-f]{1,64}$", RegexOptions.CultureInvariant)]
    private static partial Regex VersionedTouchIcon();

    /// <summary>
    /// O apple-touch-icon versionado de cada app (<c>root</c> e um por módulo), lido uma vez do <c>app-identity.json</c> que
    /// <c>scripts/app-icons.mjs</c> grava. Sem o arquivo, ilegível ou com valor fora do formato: o endereço sem versão.
    /// </summary>
    private static Dictionary<string, string> LoadTouchIcons(IWebHostEnvironment environment)
    {
        var icons = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var file = environment.WebRootFileProvider.GetFileInfo(IdentityFile);
        if (!file.Exists)
        {
            return icons;
        }

        try
        {
            using var stream = file.CreateReadStream();
            using var document = JsonDocument.Parse(stream);
            foreach (var app in document.RootElement.EnumerateObject())
            {
                if (app.Value.ValueKind == JsonValueKind.Object
                    && app.Value.TryGetProperty("appleTouchIcon", out var icon)
                    && icon.ValueKind == JsonValueKind.String
                    && icon.GetString() is { } href
                    && VersionedTouchIcon().IsMatch(href))
                {
                    icons[app.Name] = href;
                }
            }
        }
        catch (JsonException)
        {
            icons.Clear();
        }

        return icons;
    }

    private static string? Load(IWebHostEnvironment environment)
    {
        var file = environment.WebRootFileProvider.GetFileInfo(IndexFile);
        if (!file.Exists)
        {
            return null;
        }

        using var reader = new StreamReader(file.CreateReadStream(), Encoding.UTF8);
        return reader.ReadToEnd();
    }
}

/// <summary>
/// Cabeçalho <c>Cache-Control</c> dos arquivos estáticos do PWA. Os pedaços de código gerados pelo build levam o hash do
/// conteúdo no nome (<c>chunk-AB12cd34.js</c>), então um nome nunca muda de conteúdo e pode ficar em cache por um ano
/// (<c>immutable</c>). Os arquivos de nome fixo que decidem qual versão a pessoa roda (service worker, manifestos e o
/// esqueleto de abertura) precisam ser conferidos a cada uso: <c>no-cache</c> não proíbe guardar, obriga a revalidar
/// (ETag, resposta 304 sem corpo), e é o que deixa a atualização do service worker chegar logo depois de um deploy.
/// Os demais arquivos (ícones, artes, os instaladores) ficam sem cabeçalho, como antes.
/// </summary>
internal static partial class PwaCachePolicy
{
    public const string Immutable = "public, max-age=31536000, immutable";
    public const string Revalidate = "no-cache";

    /// <summary>
    /// O nome exato que o build do Angular gera, só na raiz de <c>wwwroot</c>: <c>main</c>, <c>polyfills</c> e <c>styles</c>
    /// com 8 letras maiúsculas ou dígitos, e <c>chunk</c> com 8 caracteres de base64 de URL. Um arquivo parecido sem esse
    /// hash (<c>main-legacy.js</c>) não é imutável, porque o nome não garante que o conteúdo nunca muda.
    /// </summary>
    [GeneratedRegex(@"^/(?:(?:main|polyfills|styles)-[A-Z0-9]{8}|chunk-[A-Za-z0-9_-]{8})\.(?:js|css)$", RegexOptions.CultureInvariant)]
    private static partial Regex HashedAsset();

    /// <summary>O valor para o caminho pedido, ou <c>null</c> quando o arquivo segue sem cabeçalho explícito.</summary>
    public static string? For(PathString path)
    {
        var value = path.Value ?? string.Empty;
        if (HashedAsset().IsMatch(value))
        {
            return Immutable;
        }

        var name = value[(value.LastIndexOf('/') + 1)..];
        return name.Equals("sw.js", StringComparison.OrdinalIgnoreCase)
            || name.Equals("boot-skeleton.js", StringComparison.OrdinalIgnoreCase)
            || name.EndsWith(".webmanifest", StringComparison.OrdinalIgnoreCase)
            ? Revalidate
            : null;
    }
}

public static class PwaExtensions
{
    public static IServiceCollection AddUniOverPwa(this IServiceCollection services, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(configuration);

        services.AddOptions<PwaOptions>().Bind(configuration.GetSection("Pwa"));
        services.AddSingleton<LinkPreviews>();
        services.AddSingleton<PwaIndexRenderer>();
        return services;
    }

    /// <summary>
    /// Arquivos estáticos do PWA, exceto o <c>index.html</c>, que só sai pelo endpoint de fallback. O conector do PC
    /// (<c>/conectar/*.cmd</c>), o instalador (<c>/conectar/uniover.exe</c>) e o app do Android (<c>/instalar/uniover.apk</c>)
    /// têm tipo que o servidor não conhece e daria 404: saem como download. O do Android leva o nome no cabeçalho, porque com o
    /// tipo próprio dele nem todo navegador tira o nome do endereço.
    /// </summary>
    public static IApplicationBuilder UseUniOverStaticFiles(this WebApplication app)
    {
        ArgumentNullException.ThrowIfNull(app);
        var types = new FileExtensionContentTypeProvider();
        types.Mappings[".cmd"] = "application/octet-stream";
        types.Mappings[".exe"] = "application/octet-stream";
        types.Mappings[".apk"] = "application/vnd.android.package-archive";
        return app.UseStaticFiles(new StaticFileOptions
        {
            FileProvider = new IndexHidingFileProvider(app.Environment.WebRootFileProvider),
            ContentTypeProvider = types,
            OnPrepareResponse = context =>
            {
                if (PwaCachePolicy.For(context.Context.Request.Path) is { } cacheControl)
                {
                    context.Context.Response.Headers.CacheControl = cacheControl;
                }

                if (context.File.Name.EndsWith(".apk", StringComparison.OrdinalIgnoreCase))
                {
                    context.Context.Response.Headers.ContentDisposition = "attachment; filename=\"uniover.apk\"";
                }
            },
        });
    }

    /// <summary>
    /// Entrega o <c>index.html</c> com nonce e manifest por módulo em <c>/</c>, <c>/index.html</c> e em
    /// qualquer navegação do PWA. <c>/api</c>, <c>/health</c> e <c>/openapi</c> desconhecidos dão 404.
    /// </summary>
    public static IEndpointRouteBuilder MapUniOverPwa(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        // Rotas desconhecidas dessas áreas devem dar 404 em vez de cair no index.html do PWA.
        // Só GET/HEAD: um fallback para todos os métodos vence o roteador quando o corpo vem sem Content-Type e
        // esconde o 415 (ou a execução, se o corpo é opcional) da rota real atrás de um 404.
        endpoints.MapFallback("/api/{**path}", () => Results.NotFound()).AllowAnonymous().ExcludeFromDescription().WithMetadata(new HttpMethodMetadata(["GET", "HEAD"]));
        endpoints.MapFallback("/health/{**path}", () => Results.NotFound()).AllowAnonymous();
        endpoints.MapFallback("/openapi/{**path}", () => Results.NotFound()).AllowAnonymous();

        endpoints.MapGet("/", ServeIndex).AllowAnonymous();
        endpoints.MapGet("/index.html", ServeIndex).AllowAnonymous();
        // O padrão do fallback sem rota explícita é `{*path:nonfile}`: um caminho cujo último trecho parece arquivo
        // (`/chunk-ANTIGO.js`, de uma casca anterior ao deploy) NÃO cai aqui e dá 404, em vez de receber o index.html
        // com 200 e quebrar a importação por tipo MIME. Só rotas do app (sem extensão) viram o index.html. O teste
        // `PwaStaticAssetsTests` trava essa regra.
        // Só GET/HEAD navegam: um POST em rota desconhecida não deve receber HTML com 200.
        endpoints.MapFallback(ServeIndex).AllowAnonymous().ExcludeFromDescription().WithMetadata(new HttpMethodMetadata(["GET", "HEAD"]));
        return endpoints;
    }

    private static IResult ServeIndex(HttpContext context, PwaIndexRenderer renderer, ICspNonce nonce)
    {
        // /.well-known é lido por máquinas (Android, navegadores): o que não existe ali é 404, nunca a página do app.
        if (!renderer.IsAvailable || context.Request.Path.StartsWithSegments("/.well-known"))
        {
            return Results.NotFound();
        }

        context.Response.Headers.CacheControl = "no-cache";
        return Results.Content(renderer.Render(nonce.Value, context.Request.Path), "text/html; charset=utf-8");
    }
}
