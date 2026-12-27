using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.Modules.Shopping.Infrastructure;

namespace UniOver.Modules.Shopping.Features;

/// <summary>
/// O conselho guardado em memória. Quem pede recebe na hora o que há (ou "buscando"); se o guardado tem mais de dez minutos,
/// UMA busca sai em segundo plano, com o ETag da última resposta (o Economize responde 304 quando nada mudou). Não há
/// laço nem temporizador: sem pedidos, nada é buscado e nenhum banco acorda.
/// </summary>
internal sealed partial class EconomizeAdviceCache(
    IEconomizeClient client,
    IOptions<ShoppingModuleOptions> options,
    TimeProvider time,
    IHostApplicationLifetime lifetime,
    ILogger<EconomizeAdviceCache> logger)
{
    public static readonly TimeSpan Refresh = TimeSpan.FromMinutes(10);

    private readonly Lock _sync = new();
    private Entry? _entry;
    private Task? _refresh;

    public EconomizeAdviceResponse Get()
    {
        if (!options.Value.Economize.IsActive)
        {
            return EconomizeAdviceResponse.Missing(EconomizeReasons.Disabled);
        }

        lock (_sync)
        {
            var stale = _entry is null || time.GetUtcNow() - _entry.CheckedAt >= Refresh;
            if (stale && (_refresh is null || _refresh.IsCompleted) && !lifetime.ApplicationStopping.IsCancellationRequested)
            {
                var etag = _entry?.Etag;
                _refresh = Task.Run(() => RefreshAsync(etag, lifetime.ApplicationStopping));
            }

            return _entry?.Response ?? EconomizeAdviceResponse.Missing(EconomizeReasons.Waking);
        }
    }

    private async Task RefreshAsync(string? etag, CancellationToken stopping)
    {
        EconomizeAdviceFetch fetched;
        try
        {
            fetched = await client.GetAdviceAsync(etag, stopping);
        }
        catch (OperationCanceledException) when (stopping.IsCancellationRequested)
        {
            return;
        }
        catch (Exception ex)
        {
            LogFailed(logger, ex.GetType().Name);
            fetched = new EconomizeAdviceFetch(EconomizeFetchStatus.Unavailable);
        }

        lock (_sync)
        {
            // Sempre fica uma entrada, mesmo de falha: é o que segura a próxima busca por dez minutos.
            var old = _entry;
            var response = fetched.Status switch
            {
                EconomizeFetchStatus.Available when fetched.Advice is { } advice => EconomizeAdviceResponse.From(advice),
                EconomizeFetchStatus.NotModified when old is { Response.Available: true } => old.Response,
                EconomizeFetchStatus.Disabled => EconomizeAdviceResponse.Missing(EconomizeReasons.Disabled),
                EconomizeFetchStatus.Unauthorized => EconomizeAdviceResponse.Missing(EconomizeReasons.Unauthorized),
                _ => EconomizeAdviceResponse.Missing(EconomizeReasons.Unavailable),
            };
            var keptEtag = fetched.Status switch
            {
                EconomizeFetchStatus.Available => fetched.Etag,
                EconomizeFetchStatus.NotModified when old is { Response.Available: true } => old.Etag,
                _ => null,
            };
            _entry = new Entry(time.GetUtcNow(), keptEtag, response);
        }
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "Leitura do conselho do Economize falhou ({ErrorType}).")]
    private static partial void LogFailed(ILogger logger, string errorType);

    private sealed record Entry(DateTimeOffset CheckedAt, string? Etag, EconomizeAdviceResponse Response);
}
