using System.Data.Common;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace UniOver.BuildingBlocks.Web;

/// <summary>
/// Último recurso para exceção não tratada: registra no log e devolve 500 genérico. O texto da exceção só
/// aparece em Development, para não vazar caminho, SQL ou stack trace ao cliente.
/// </summary>
internal sealed partial class GlobalExceptionHandler(
    IProblemDetailsService problemDetails,
    IHostEnvironment environment,
    IOptions<DatabaseOutageOptions> outage,
    ILogger<GlobalExceptionHandler> logger) : IExceptionHandler
{
    /// <summary>Profundidade da busca na cadeia de exceções internas (o EF embrulha o erro do driver um ou dois níveis abaixo).</summary>
    private const int MaxInnerDepth = 8;

    [LoggerMessage(Level = LogLevel.Error, Message = "Exceção não tratada em {Method} {Route}")]
    private static partial void LogUnhandled(ILogger logger, Exception exception, string method, string route);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Banco indisponível ({ExceptionType}) em {Method} {Route}: 503")]
    private static partial void LogDatabaseUnavailable(ILogger logger, string exceptionType, string method, string route);

    /// <summary>
    /// Erro transitório de banco em qualquer ponto da cadeia. O driver marca como transitória a falha de conexão (recusada,
    /// prazo esgotado, pool esgotado, conexão caída); o EF a embrulha num <see cref="InvalidOperationException"/>.
    /// </summary>
    internal static bool IsDatabaseUnavailable(Exception exception)
    {
        var current = exception;
        for (var depth = 0; current is not null && depth < MaxInnerDepth; depth++)
        {
            if (current is DbException { IsTransient: true })
            {
                return true;
            }

            current = current.InnerException;
        }

        return false;
    }

    public async ValueTask<bool> TryHandleAsync(HttpContext httpContext, Exception exception, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(httpContext);
        ArgumentNullException.ThrowIfNull(exception);

        // Corpo malformado ou sem Content-Type é erro do cliente (400/415), não falha do servidor: o Kestrel e o
        // vinculador de parâmetros já trazem o status certo na exceção.
        if (exception is BadHttpRequestException { StatusCode: >= 400 and < 500 } badRequest)
        {
            httpContext.Response.StatusCode = badRequest.StatusCode;
            return await problemDetails.TryWriteAsync(new ProblemDetailsContext
            {
                HttpContext = httpContext,
                ProblemDetails = new Microsoft.AspNetCore.Mvc.ProblemDetails
                {
                    Status = badRequest.StatusCode,
                    Title = badRequest.StatusCode switch
                    {
                        StatusCodes.Status415UnsupportedMediaType => "Tipo de conteúdo não suportado.",
                        StatusCodes.Status413PayloadTooLarge => "O corpo da requisição é grande demais.",
                        _ => "Requisição inválida.",
                    },
                },
            });
        }

        // O middleware limpa o endpoint atual antes de chamar o tratador e guarda o original na feature.
        var endpoint = httpContext.Features.Get<IExceptionHandlerFeature>()?.Endpoint;

        // Banco fora do ar é indisponibilidade, não defeito: 503 com Retry-After deixa o cliente tentar de novo depois. A causa
        // vai ao log só como tipo, nunca à resposta (pode citar servidor ou conexão).
        if (IsDatabaseUnavailable(exception))
        {
            LogDatabaseUnavailable(logger, exception.GetType().Name, httpContext.Request.Method, RequestLoggingExtensions.RouteTemplate(endpoint));
            var retryAfter = Math.Max(1, outage.Value.RetryAfterSeconds);
            httpContext.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
            httpContext.Response.Headers.RetryAfter = retryAfter.ToString(System.Globalization.CultureInfo.InvariantCulture);
            return await problemDetails.TryWriteAsync(new ProblemDetailsContext
            {
                HttpContext = httpContext,
                ProblemDetails = new Microsoft.AspNetCore.Mvc.ProblemDetails
                {
                    Status = StatusCodes.Status503ServiceUnavailable,
                    Title = "Serviço temporariamente indisponível. Tente de novo em instantes.",
                },
            });
        }
        LogUnhandled(logger, exception, httpContext.Request.Method, RequestLoggingExtensions.RouteTemplate(endpoint));

        httpContext.Response.StatusCode = StatusCodes.Status500InternalServerError;
        var problem = new Microsoft.AspNetCore.Mvc.ProblemDetails
        {
            Status = StatusCodes.Status500InternalServerError,
            Title = "Erro interno.",
            Detail = environment.IsDevelopment() ? exception.ToString() : null,
        };

        return await problemDetails.TryWriteAsync(new ProblemDetailsContext
        {
            HttpContext = httpContext,
            ProblemDetails = problem,
            Exception = exception,
        });
    }
}
