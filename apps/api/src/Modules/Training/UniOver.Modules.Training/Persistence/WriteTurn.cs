using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;

namespace UniOver.Modules.Training.Persistence;

/// <summary>
/// A vez de gravar uma linha: pedidos simultâneos da mesma linha entram em fila, e cada um lê o que o anterior gravou.
/// Outras linhas não esperam. O treino e as séries dele não passam por aqui: a fila deles é a trava da linha do treino.
/// </summary>
internal static class WriteTurn
{
    // O mesmo prazo que o driver dá à espera da trava quando nada é configurado.
    private const int DefaultTimeoutSeconds = 30;

    private static readonly WriteGate Gate = new();

    /// <summary>
    /// Espera a vez da linha (nome fixo do registro + chave natural), primeiro no processo e depois na trava do banco, já
    /// dentro da transação; o fim da transação solta as duas. Cada transação pede uma vez só, então dois pedidos nunca
    /// esperam um pelo outro. O <c>updated_at</c> deve ser lido depois desta espera: a leitura incremental anda por ele, e
    /// um valor de antes da fila ficaria atrás do que o aparelho já leu.
    /// </summary>
    public static async Task<WriteTurnTransaction> BeginWriteTurnAsync(
        this TrainingDbContext db, string record, string naturalKey, CancellationToken cancellationToken)
    {
        var lockKey = $"uniover:{record}:{naturalKey}";
        var turn = await db.EnterGateAsync(lockKey, cancellationToken);
        IDbContextTransaction? transaction = null;
        try
        {
            transaction = await db.Database.BeginTransactionAsync(cancellationToken);
            await db.Database.ExecuteSqlAsync($"SELECT pg_advisory_xact_lock(hashtextextended({lockKey}, 0))", cancellationToken);
            return new WriteTurnTransaction(transaction, turn);
        }
        catch
        {
            using (turn)
            {
                if (transaction is not null)
                {
                    await transaction.DisposeAsync();
                }
            }

            throw;
        }
    }

    /// <summary>Só a fila do processo, para quem pede a própria trava do banco: entre antes de abrir a transação.</summary>
    public static Task<IDisposable> EnterGateAsync(this TrainingDbContext db, string key, CancellationToken cancellationToken) =>
        Gate.EnterAsync(key, TimeSpan.FromSeconds(db.Database.GetCommandTimeout() ?? DefaultTimeoutSeconds), cancellationToken);
}

/// <summary>A transação de uma vez: ao terminar, devolve a conexão e só então chama o próximo da fila.</summary>
internal sealed class WriteTurnTransaction(IDbContextTransaction transaction, IDisposable turn) : IAsyncDisposable
{
    public Task CommitAsync(CancellationToken cancellationToken) => transaction.CommitAsync(cancellationToken);

    public async ValueTask DisposeAsync()
    {
        using (turn)
        {
            await transaction.DisposeAsync();
        }
    }
}
