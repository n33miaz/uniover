using System.Data.Common;
using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore.Diagnostics;
using UniOver.Modules.Training.Domain;

namespace UniOver.IntegrationTests.Training;

/// <summary>O fim da disputa: o instante do pedido principal (o mais novo), a resposta dele e a do último rival.</summary>
internal sealed record RivalOutcome(DateTimeOffset NewestAt, JsonElement Newest, JsonElement LastRival);

/// <summary>
/// Segura cada <c>UPDATE</c> da tabela feito pelo pedido principal até um pedido rival da mesma linha terminar ou entrar
/// na fila dela (pedir a trava do Postgres). Sem espera fixa: a ordem dos dois é sempre a mesma.
/// </summary>
internal sealed class RivalOnEverySave(string table) : DbCommandInterceptor
{
    // Só para o teste terminar se alguém trocar a trava por tentativas sem limite.
    private const int MaxRivals = 100;

    private readonly string _update = $"UPDATE training.{table} ";
    private readonly List<Task<HttpResponseMessage>> _rivals = [];
    private Func<int, Task<HttpResponseMessage>>? _sendRival;
    private TaskCompletionSource? _rivalQueued;
    private DateTimeOffset? _turnAskedAt;

    /// <summary>
    /// Cria a linha e depois a troca com um rival em cada gravação. Cada rival é mais novo que o guardado e mais velho que
    /// o pedido principal: sem a vez por linha, ele sempre passa na frente. <paramref name="put"/> recebe o relógio do
    /// aparelho e se o pedido é o principal (que grava outro valor).
    /// </summary>
    public async Task<RivalOutcome> RunAsync(Func<DateTimeOffset, bool, Task<HttpResponseMessage>> put)
    {
        var start = DateTimeOffset.UtcNow;
        using (var first = await put(start, false))
        {
            first.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        _sendRival = turn => put(start.AddSeconds(turn), false);
        using var newest = await put(start.AddHours(1), true);
        _sendRival = null;
        var rivals = await Task.WhenAll(_rivals);
        try
        {
            rivals.Should().NotBeEmpty("a disputa foi provocada").And.OnlyContain(r => r.StatusCode == HttpStatusCode.OK);
            newest.StatusCode.Should().Be(HttpStatusCode.OK, "a escrita mais nova não pode depender de sorte para entrar");
            var body = await TrainingApp.JsonAsync(newest);
            _turnAskedAt.Should().NotBeNull("a escrita espera a vez da linha");
            body.GetProperty("updatedAt").GetDateTimeOffset().Should().BeAfter(
                _turnAskedAt!.Value, "um instante lido antes da espera ficaria atrás do que o aparelho já leu");
            return new RivalOutcome(TimeStamps.ToStorage(start.AddHours(1)), body, await TrainingApp.JsonAsync(rivals[^1]));
        }
        finally
        {
            foreach (var rival in rivals)
            {
                rival.Dispose();
            }
        }
    }

    public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
        DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
    {
        NoteTurnRequest(command);
        return base.NonQueryExecutingAsync(command, eventData, result, cancellationToken);
    }

    public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
        DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
    {
        NoteTurnRequest(command);

        // Com um rival em andamento, a gravação que passa por aqui é a dele: segue direto.
        if (_sendRival is { } send
            && _rivals.Count < MaxRivals
            && Volatile.Read(ref _rivalQueued) is null
            && command.CommandText.Contains(_update, StringComparison.OrdinalIgnoreCase))
        {
            var queued = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            Volatile.Write(ref _rivalQueued, queued);
            var rival = send(_rivals.Count + 1);
            _rivals.Add(rival);
            await Task.WhenAny(rival, queued.Task).WaitAsync(TimeSpan.FromSeconds(30), cancellationToken);
            Volatile.Write(ref _rivalQueued, null);
        }

        return await base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
    }

    /// <summary>A vez é pedida por trava consultiva ou, no treino e nas séries dele, pela trava da linha do treino.</summary>
    private void NoteTurnRequest(DbCommand command)
    {
        if (_sendRival is null
            || !(command.CommandText.Contains("pg_advisory_xact_lock", StringComparison.OrdinalIgnoreCase)
                || command.CommandText.Contains("FOR UPDATE", StringComparison.OrdinalIgnoreCase)))
        {
            return;
        }

        // O primeiro pedido depois de armar é sempre o do principal: os rivais só saem quando ele vai gravar.
        _turnAskedAt ??= DateTimeOffset.UtcNow;
        Volatile.Read(ref _rivalQueued)?.TrySetResult();
    }
}
