using System.Collections.Concurrent;
using System.Data.Common;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Shopping.Persistence;
using UniOver.Modules.Training.Persistence;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.IntegrationTests.Infrastructure;

/// <summary>
/// Conta os comandos que chegam ao banco, de qualquer módulo, guardando o início do texto: todos os do host enquanto
/// <see cref="Enabled"/> estiver ligado, ou só os de uma ação (<see cref="DuringAsync"/>).
/// </summary>
internal sealed class CommandCounter : DbCommandInterceptor
{
    private readonly ConcurrentQueue<string> _seen = new();

    // A lista da medida em curso, vista só pela ação medida e pelo que ela inicia.
    private readonly AsyncLocal<ConcurrentQueue<string>?> _measured = new();
    private volatile bool _enabled;

    public bool Enabled
    {
        get => _enabled;
        set => _enabled = value;
    }

    public int Count => _seen.Count;

    /// <summary>How many of the commands seen mention this table.</summary>
    public int CountOf(string table) => _seen.Count(text => text.Contains(table, StringComparison.Ordinal));

    public string Summary => string.Join(" | ", _seen.Take(8).Select(Shorten));

    /// <summary>Liga o contador ao contexto de cada módulo do host.</summary>
    public void Watch(IServiceCollection services)
    {
        // Sem isto o TestServer atende o pedido fora do contexto de quem chamou, e a medida não veria os comandos da rota.
        services.Configure<TestServerOptions>(options => options.PreserveExecutionContext = true);
        services.ConfigureDbContext<DevicesDbContext>(builder => builder.AddInterceptors(this));
        services.ConfigureDbContext<TvDbContext>(builder => builder.AddInterceptors(this));
        services.ConfigureDbContext<IdentityDbContext>(builder => builder.AddInterceptors(this));
        services.ConfigureDbContext<TrainingDbContext>(builder => builder.AddInterceptors(this));
        services.ConfigureDbContext<ShoppingDbContext>(builder => builder.AddInterceptors(this));
    }

    /// <summary>Só os comandos que a ação mandou ao banco; os de um serviço de fundo que rode junto ficam de fora.</summary>
    public async Task<IReadOnlyList<string>> DuringAsync(Func<Task> action)
    {
        ArgumentNullException.ThrowIfNull(action);

        // O valor vale só dentro deste método assíncrono: quem chamou volta sem ele.
        var measured = new ConcurrentQueue<string>();
        _measured.Value = measured;
        await action();
        return [.. measured.Select(Shorten)];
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
        _measured.Value?.Enqueue(command.CommandText);
        if (_enabled)
        {
            _seen.Enqueue(command.CommandText);
        }
    }
}
