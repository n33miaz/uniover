using System.Threading.Channels;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace UniOver.Modules.Identity.Security;

/// <summary>Fila limitada em memória: a resposta pública nunca espera o provedor nem devolve o segredo.</summary>
internal sealed class RecoveryEmailQueue
{
    private readonly Channel<(string Email, string Token)> channel = Channel.CreateBounded<(string, string)>(
        new BoundedChannelOptions(100) { SingleReader = true, SingleWriter = false, FullMode = BoundedChannelFullMode.Wait });

    public bool TryQueue(string email, string token) => channel.Writer.TryWrite((email, token));

    public IAsyncEnumerable<(string Email, string Token)> ReadAllAsync(CancellationToken cancellationToken) =>
        channel.Reader.ReadAllAsync(cancellationToken);
}

/// <summary>Says once, at the start, whether recovery e-mail is on and with which provider. Only fixed names are written, never a setting.</summary>
internal sealed partial class RecoveryEmailStartupNotice(
    IOptions<PasswordRecoveryEmailOptions> options, ILogger<RecoveryEmailStartupNotice> logger) : IHostedService
{
    public Task StartAsync(CancellationToken cancellationToken)
    {
        if (options.Value.Enabled) LogOn(options.Value.UsesGmail ? "Gmail" : "Resend");
        else LogOff();
        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    [LoggerMessage(EventId = 1, Level = LogLevel.Information, Message = "Recovery e-mail is on, provider {Provider}.")]
    private partial void LogOn(string provider);

    [LoggerMessage(EventId = 2, Level = LogLevel.Information, Message = "Recovery e-mail is off.")]
    private partial void LogOff();
}

/// <summary>Entrega o link fora da requisição. Uma queda perde só o envio pendente; o link nunca é persistido em claro.</summary>
internal sealed partial class RecoveryEmailWorker(
    RecoveryEmailQueue queue, IServiceScopeFactory scopes, ILogger<RecoveryEmailWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await foreach (var (email, token) in queue.ReadAllAsync(stoppingToken))
        {
            try
            {
                using var scope = scopes.CreateScope();
                var sender = scope.ServiceProvider.GetRequiredService<IRecoveryEmailSender>();
                if (!await sender.TrySendAsync(email, token, stoppingToken)) LogNotDelivered();
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception error)
            {
                // Um provedor indisponível não derruba o host. Só o tipo vai para o log: a mensagem pode citar o e-mail ou o token.
                LogFailed(error.GetType().Name);
            }
        }
    }

    [LoggerMessage(EventId = 1, Level = LogLevel.Warning, Message = "Recovery e-mail was not delivered.")]
    private partial void LogNotDelivered();

    [LoggerMessage(EventId = 2, Level = LogLevel.Warning, Message = "Recovery e-mail worker failed: {ErrorType}.")]
    private partial void LogFailed(string errorType);
}
