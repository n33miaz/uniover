using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace UniOver.Modules.Shopping.Features;

/// <summary>O andamento de uma importação, lido pela tela enquanto ela corre.</summary>
internal sealed class EconomizeImportJob
{
    private readonly Lock _sync = new();
    private bool _running = true;
    private int _imported;
    private int _existing;
    private int _ignored;
    private string? _error;
    private DateTimeOffset? _finishedAt;

    public bool Running
    {
        get
        {
            lock (_sync)
            {
                return _running;
            }
        }
    }

    public void Add(int imported, int existing, int ignored)
    {
        lock (_sync)
        {
            _imported += imported;
            _existing += existing;
            _ignored += ignored;
        }
    }

    public void Fail(string reason)
    {
        lock (_sync)
        {
            _error = reason;
        }
    }

    public void Finish(DateTimeOffset at)
    {
        lock (_sync)
        {
            _running = false;
            _finishedAt = at;
        }
    }

    /// <summary>Terminou antes de <paramref name="cutoff"/>: já não interessa à tela.</summary>
    public bool FinishedBefore(DateTimeOffset cutoff)
    {
        lock (_sync)
        {
            return !_running && _finishedAt <= cutoff;
        }
    }

    public EconomizeImportStatusResponse Snapshot()
    {
        lock (_sync)
        {
            return new(_running, !_running, _imported, _existing, _ignored, _error);
        }
    }
}

/// <summary>
/// Uma importação por grupo, em segundo plano. Começar de novo enquanto uma corre devolve a que já corre. O trabalho para
/// quando o servidor desliga (o token de desligamento chega ao pedido HTTP, à espera e ao banco). O resultado de uma
/// importação terminada fica <see cref="Retention"/> para a tela ler; depois some no próximo acesso (sem temporizador).
/// </summary>
internal sealed partial class EconomizeImportQueue(
    IServiceScopeFactory scopes, IHostApplicationLifetime lifetime, TimeProvider time, ILogger<EconomizeImportQueue> logger)
{
    public static readonly TimeSpan Retention = TimeSpan.FromHours(1);

    private readonly Lock _sync = new();
    private readonly Dictionary<Guid, EconomizeImportJob> _jobs = [];

    public EconomizeImportStatusResponse Get(Guid groupId)
    {
        lock (_sync)
        {
            Prune();
            return _jobs.TryGetValue(groupId, out var job) ? job.Snapshot() : EconomizeImportStatusResponse.Idle;
        }
    }

    public EconomizeImportStatusResponse Start(Guid groupId, Guid userId)
    {
        EconomizeImportJob job;
        lock (_sync)
        {
            Prune();
            if (_jobs.TryGetValue(groupId, out var running) && running.Running)
            {
                return running.Snapshot();
            }

            job = new EconomizeImportJob();
            _jobs[groupId] = job;
        }

        var stopping = lifetime.ApplicationStopping;
        _ = Task.Run(() => RunAsync(groupId, userId, job, stopping), CancellationToken.None);
        return job.Snapshot();
    }

    private async Task RunAsync(Guid groupId, Guid userId, EconomizeImportJob job, CancellationToken stopping)
    {
        try
        {
            await using var scope = scopes.CreateAsyncScope();
            await scope.ServiceProvider.GetRequiredService<EconomizeImportRunner>().RunAsync(groupId, userId, job, stopping);
        }
        catch (OperationCanceledException) when (stopping.IsCancellationRequested)
        {
            job.Fail(EconomizeReasons.Unavailable);
        }
        catch (Exception ex)
        {
            LogFailed(logger, ex.GetType().Name);
            job.Fail(EconomizeReasons.Unavailable);
        }
        finally
        {
            job.Finish(time.GetUtcNow());
        }
    }

    /// <summary>Chamado com a trava: tira as importações terminadas há mais de <see cref="Retention"/>.</summary>
    private void Prune()
    {
        var cutoff = time.GetUtcNow() - Retention;
        foreach (var (groupId, job) in _jobs)
        {
            if (job.FinishedBefore(cutoff))
            {
                _jobs.Remove(groupId);
            }
        }
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "Importação do Economize interrompida ({ErrorType}).")]
    private static partial void LogFailed(ILogger logger, string errorType);
}
