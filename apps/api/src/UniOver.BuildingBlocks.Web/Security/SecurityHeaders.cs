using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;

namespace UniOver.BuildingBlocks.Web;

/// <summary>Nonce de CSP da requisição atual (um por requisição, mesmo valor no cabeçalho e no HTML).</summary>
public interface ICspNonce
{
    string Value { get; }
}

internal sealed class CspNonce : ICspNonce
{
    // 16 bytes aleatórios em base64: imprevisível e curto o bastante para o cabeçalho.
    private readonly Lazy<string> _value = new(() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(16)));

    public string Value => _value.Value;
}

/// <summary>Como os Trusted Types são declarados ao navegador (ADR 0014).</summary>
public enum TrustedTypesMode
{
    /// <summary>Nenhum cabeçalho.</summary>
    Off,

    /// <summary>Num cabeçalho à parte: o navegador só relata, sem barrar.</summary>
    ReportOnly,

    /// <summary>Na política principal: o navegador barra.</summary>
    Enforce,
}

public sealed class SecurityHeadersOptions
{
    public const string NoncePlaceholder = "{nonce}";

    /// <summary>
    /// <c>angular</c> é a política que o próprio framework cria, sob demanda; <c>uniover#sw</c> é a do registro do service worker
    /// (<c>register-sw.ts</c>). O servidor do e2e (<c>app-server.mjs</c>) repete este texto.
    /// </summary>
    internal const string TrustedTypesDirectives =
        "require-trusted-types-for 'script'; trusted-types angular uniover#sw";

    /// <summary>Sem <c>unsafe-inline</c> em nenhuma diretiva; estilos só por nonce.</summary>
    public string ContentSecurityPolicy { get; set; } =
        "default-src 'self'; script-src 'self'; style-src 'self' 'nonce-{nonce}'; img-src 'self' data:; "
        + "font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; object-src 'none'; "
        + "base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

    public TrustedTypesMode TrustedTypes { get; set; } = TrustedTypesMode.ReportOnly;

    public string PermissionsPolicy { get; set; } =
        "camera=(), microphone=(), geolocation=(), payment=(), usb=(), bluetooth=()";

    public int HstsMaxAgeSeconds { get; set; } = 31536000;
}

internal sealed partial class SecurityHeadersMiddleware(
    RequestDelegate next,
    IOptions<SecurityHeadersOptions> options,
    IWebHostEnvironment environment)
{
    private const string ScriptSource = "script-src 'self'";

    // Lido uma vez, quando o servidor sobe: o arquivo não muda enquanto ele roda.
    private readonly string _policy = AllowImportMap(options.Value.ContentSecurityPolicy, environment);

    [GeneratedRegex("<script type=\"importmap\">(?<text>.*?)</script>", RegexOptions.Singleline)]
    private static partial Regex ImportMap();

    /// <summary>
    /// O único script em linha aceito: o mapa de importações do <c>index.html</c> servido (<c>stable-imports.mjs</c>), pelo
    /// SHA-256 do texto. Sem o mapa a política não muda. O servidor do e2e (<c>app-server.mjs</c>) repete esta regra.
    /// </summary>
    private static string AllowImportMap(string policy, IWebHostEnvironment environment)
    {
        var index = environment.WebRootFileProvider.GetFileInfo(PwaIndexRenderer.IndexFile);
        if (!index.Exists)
        {
            return policy;
        }

        using var reader = new StreamReader(index.CreateReadStream(), Encoding.UTF8);
        var map = ImportMap().Match(reader.ReadToEnd());
        if (!map.Success)
        {
            return policy;
        }

        var hash = Convert.ToBase64String(SHA256.HashData(Encoding.UTF8.GetBytes(map.Groups["text"].Value)));
        return policy.Replace(ScriptSource, $"{ScriptSource} 'sha256-{hash}'", StringComparison.Ordinal);
    }

    public Task InvokeAsync(HttpContext context)
    {
        var settings = options.Value;
        var hsts = environment.IsDevelopment()
            ? null
            : $"max-age={settings.HstsMaxAgeSeconds}; includeSubDomains";

        // OnStarting em vez de escrever agora: o tratador de exceção limpa os cabeçalhos da resposta, e assim
        // a resposta final (inclusive a de erro) sempre sai protegida.
        context.Response.OnStarting(() =>
        {
            var headers = context.Response.Headers;
            var nonce = context.RequestServices.GetRequiredService<ICspNonce>().Value;

            var policy = _policy.Replace(
                SecurityHeadersOptions.NoncePlaceholder, nonce, StringComparison.Ordinal);
            headers.ContentSecurityPolicy = settings.TrustedTypes == TrustedTypesMode.Enforce
                ? $"{policy}; {SecurityHeadersOptions.TrustedTypesDirectives}"
                : policy;
            if (settings.TrustedTypes == TrustedTypesMode.ReportOnly)
            {
                headers.ContentSecurityPolicyReportOnly = SecurityHeadersOptions.TrustedTypesDirectives;
            }

            headers.XContentTypeOptions = "nosniff";
            headers["Referrer-Policy"] = "no-referrer";
            headers["Permissions-Policy"] = settings.PermissionsPolicy;
            headers["Cross-Origin-Opener-Policy"] = "same-origin";
            if (hsts is not null)
            {
                headers.StrictTransportSecurity = hsts;
            }

            if (context.Request.Path.StartsWithSegments("/api", StringComparison.OrdinalIgnoreCase))
            {
                headers.CacheControl = "no-store";
            }

            return Task.CompletedTask;
        });

        return next(context);
    }
}

public static class SecurityHeadersExtensions
{
    public static IServiceCollection AddUniOverSecurityHeaders(this IServiceCollection services, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(configuration);

        services.AddOptions<SecurityHeadersOptions>()
            .Bind(configuration.GetSection("SecurityHeaders"))
            // O Bind já recusa um nome desconhecido, mas aceita qualquer número.
            .Validate(settings => Enum.IsDefined(settings.TrustedTypes), "SecurityHeaders:TrustedTypes aceita Off, ReportOnly ou Enforce.")
            .ValidateOnStart();
        services.AddScoped<ICspNonce, CspNonce>();
        return services;
    }

    /// <summary>Cabeçalhos de segurança em toda resposta. Sem CORS: o PWA e a API são da mesma origem.</summary>
    public static IApplicationBuilder UseUniOverSecurityHeaders(this IApplicationBuilder app)
    {
        ArgumentNullException.ThrowIfNull(app);
        return app.UseMiddleware<SecurityHeadersMiddleware>();
    }
}
