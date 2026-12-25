using System.Collections.Concurrent;
using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Shopping.Persistence;
using UniOver.Modules.Training.Persistence;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.IntegrationTests.Infrastructure;

/// <summary>Conta todo comando que chega ao banco, de qualquer módulo, enquanto estiver ligado, guardando o início do texto.</summary>
internal sealed class CommandCounter : DbCommandInterceptor
{
    private readonly ConcurrentQueue<string> _seen = new();
    private volatile bool _enabled;

    public bool Enabled
    {
        get => _enabled;
        set => _enabled = value;
    }

    public int Count => _seen.Count;

    public string Summary => string.Join(" | ", _seen.Take(8).Select(Shorten));

    /// <summary>Liga o contador ao contexto de cada módulo do host.</summary>
    public void Watch(IServiceCollection services)
    {
        services.ConfigureDbContext<DevicesDbContext>(builder => builder.AddInterceptors(this));
        services.ConfigureDbContext<TvDbContext>(builder => builder.AddInterceptors(this));
        services.ConfigureDbContext<IdentityDbContext>(builder => builder.AddInterceptors(this));
        services.ConfigureDbContext<TrainingDbContext>(builder => builder.AddInterceptors(this));
        services.ConfigureDbContext<ShoppingDbContext>(builder => builder.AddInterceptors(this));
    }

    /// <summary>Os comandos que chegaram ao banco durante a ação (os de um serviço de fundo que rode junto também entram).</summary>
    public async Task<IReadOnlyList<string>> DuringAsync(Func<Task> action)
    {
        ArgumentNullException.ThrowIfNull(action);

        _seen.Clear();
        Enabled = true;
        try
        {
            await action();
        }
        finally
        {
            Enabled = false;
        }

        return [.. _seen.Select(Shorten)];
    }

    private static string Shorten(string text)
    {
        var line = text.ReplaceLineEndings(" ");
        return line.Length <= 90 ? line : line[..90];
    }

    public override ValueTask<DbDataReader> ReaderExecutedAsync(
        DbCommand command, CommandExecutedEventData eventData, DbDataReader result, CancellationToken cancellationToken = default)
    {
        Observe(command);
        return base.ReaderExecutedAsync(command, eventData, result, cancellationToken);
    }

    public override ValueTask<int> NonQueryExecutedAsync(
        DbCommand command, CommandExecutedEventData eventData, int result, CancellationToken cancellationToken = default)
    {
        Observe(command);
        return base.NonQueryExecutedAsync(command, eventData, result, cancellationToken);
    }

    public override ValueTask<object?> ScalarExecutedAsync(
        DbCommand command, CommandExecutedEventData eventData, object? result, CancellationToken cancellationToken = default)
    {
        Observe(command);
        return base.ScalarExecutedAsync(command, eventData, result, cancellationToken);
    }

    private void Observe(DbCommand command)
    {
        if (_enabled)
        {
            _seen.Enqueue(command.CommandText);
        }
    }
}
