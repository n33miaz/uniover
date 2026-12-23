using Microsoft.EntityFrameworkCore;
using Npgsql;
using UniOver.Modules.Training.Domain;
using UniOver.Modules.Training.Domain.Body;
using UniOver.Modules.Training.Persistence;

namespace UniOver.Modules.Training.Features.Body.UpsertBodyEntry;

/// <summary>
/// Cria, edita ou apaga (por lápide) a medição do usuário. É idempotente pelo id, com ou sem o filtro de
/// <c>Idempotency-Key</c>: o reenvio não muda nada, e envios simultâneos do mesmo id entram em fila (<see cref="WriteTurn"/>):
/// cada um lê o que o anterior gravou e aplica o último a escrever. O servidor não calcula nada de saúde: guarda o que o
/// aparelho mandou, com o método da gordura. A lápide esvazia os valores: o dono apagou, não há por que mantê-los.
/// </summary>
internal sealed class UpsertBodyEntryHandler(TrainingDbContext db, TimeProvider time)
{
    // Com a vez por linha, dois pedidos daqui nunca disputam a gravação. As tentativas só cobrem quem grava sem ela, como a
    // versão anterior da API ainda no ar durante uma publicação.
    private const int MaxAttempts = 8;

    public async Task<UpsertBodyEntryResult> HandleAsync(UpsertBodyEntryCommand command, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(command);

        if (LastWriterWins.IsClockAhead(command.ClientUpdatedAt, TimeStamps.ToStorage(time.GetUtcNow())))
        {
            return new UpsertBodyEntryResult(UpsertBodyEntryOutcome.ClockAhead);
        }

        // Medição viva sem valor nenhum não tem o que guardar. A lápide pode vir vazia: o aparelho que apagou pode nem ter
        // chegado a enviar a medição.
        if (!command.Deleted && !command.HasAnyValue)
        {
            return new UpsertBodyEntryResult(UpsertBodyEntryOutcome.Empty);
        }

        for (var attempt = 0; attempt < MaxAttempts; attempt++)
        {
            await using var transaction = await db.BeginWriteTurnAsync("body-entry", $"{command.Id:N}", cancellationToken);
            var now = TimeStamps.ToStorage(time.GetUtcNow());
            var row = await db.Set<BodyEntry>().SingleOrDefaultAsync(e => e.Id == command.Id, cancellationToken);
            if (row is null)
            {
                row = new BodyEntry { Id = command.Id, UserId = command.UserId, CreatedAt = now };
                Apply(row, command, now);
                db.Set<BodyEntry>().Add(row);
            }
            else if (row.UserId != command.UserId)
            {
                // A medição de outra pessoa não existe para este usuário (e a resposta não diz que existe).
                return new UpsertBodyEntryResult(UpsertBodyEntryOutcome.NotFound);
            }
            else if (!LastWriterWins.ShouldApply(command.ClientUpdatedAt, row.ClientUpdatedAt) || IsSame(row, command))
            {
                // Escrita mais velha (ou reenvio idêntico): vale o que já está guardado.
                return new UpsertBodyEntryResult(UpsertBodyEntryOutcome.Ok, BodyEntryResponse.From(row));
            }
            else
            {
                Apply(row, command, now);
            }

            try
            {
                await db.SaveChangesAsync(cancellationToken);
                await transaction.CommitAsync(cancellationToken);
                return new UpsertBodyEntryResult(UpsertBodyEntryOutcome.Ok, BodyEntryResponse.From(row));
            }
            catch (DbUpdateConcurrencyException)
            {
                db.ChangeTracker.Clear();
            }
            catch (DbUpdateException ex) when (ex.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
            {
                // Id repetido (outra escrita da mesma medição ganhou): relê e decide de novo; a próxima rodada aplica o
                // último a escrever.
                db.ChangeTracker.Clear();
            }
        }

        throw new InvalidOperationException("Não foi possível gravar a medição: muitas escritas concorrentes no mesmo registro.");
    }

    private static void Apply(BodyEntry row, UpsertBodyEntryCommand command, DateTimeOffset now)
    {
        row.MeasuredOn = command.MeasuredOn;

        // Lápide: a linha fica (outro aparelho precisa saber que a medição foi apagada), sem os valores; reversível por um
        // PUT mais novo, que sempre leva a medição inteira.
        var keep = !command.Deleted;
        row.WeightKg = keep ? command.WeightKg : null;
        row.BodyFatPct = keep ? command.BodyFatPct : null;
        row.FatMethod = keep ? command.FatMethod : null;
        row.WaistCm = keep ? command.WaistCm : null;
        row.NeckCm = keep ? command.NeckCm : null;
        row.HipCm = keep ? command.HipCm : null;
        row.ArmCm = keep ? command.ArmCm : null;
        row.ThighCm = keep ? command.ThighCm : null;
        row.ChestCm = keep ? command.ChestCm : null;
        row.AbdomenCm = keep ? command.AbdomenCm : null;
        row.ForearmCm = keep ? command.ForearmCm : null;
        row.CalfCm = keep ? command.CalfCm : null;
        row.ArmRightCm = keep ? command.ArmRightCm : null;
        row.ArmLeftCm = keep ? command.ArmLeftCm : null;
        row.ForearmRightCm = keep ? command.ForearmRightCm : null;
        row.ForearmLeftCm = keep ? command.ForearmLeftCm : null;
        row.ThighRightCm = keep ? command.ThighRightCm : null;
        row.ThighLeftCm = keep ? command.ThighLeftCm : null;
        row.CalfRightCm = keep ? command.CalfRightCm : null;
        row.CalfLeftCm = keep ? command.CalfLeftCm : null;
        row.ChestSkinfoldMm = keep ? command.ChestSkinfoldMm : null;
        row.AbdomenSkinfoldMm = keep ? command.AbdomenSkinfoldMm : null;
        row.ThighSkinfoldMm = keep ? command.ThighSkinfoldMm : null;
        row.Note = keep ? command.Note : null;
        row.DeletedAt = command.Deleted ? now : null;
        row.ClientUpdatedAt = command.ClientUpdatedAt;
        row.UpdatedAt = now;
    }

    private static bool IsSame(BodyEntry row, UpsertBodyEntryCommand command)
    {
        if (row.ClientUpdatedAt != command.ClientUpdatedAt || row.IsDeleted != command.Deleted || row.MeasuredOn != command.MeasuredOn)
        {
            return false;
        }

        return command.Deleted
            || (row.WeightKg == command.WeightKg
                && row.BodyFatPct == command.BodyFatPct
                && row.FatMethod == command.FatMethod
                && row.WaistCm == command.WaistCm
                && row.NeckCm == command.NeckCm
                && row.HipCm == command.HipCm
                && row.ArmCm == command.ArmCm
                && row.ThighCm == command.ThighCm
                && row.ChestCm == command.ChestCm
                && row.AbdomenCm == command.AbdomenCm
                && row.ForearmCm == command.ForearmCm
                && row.CalfCm == command.CalfCm
                && row.ArmRightCm == command.ArmRightCm
                && row.ArmLeftCm == command.ArmLeftCm
                && row.ForearmRightCm == command.ForearmRightCm
                && row.ForearmLeftCm == command.ForearmLeftCm
                && row.ThighRightCm == command.ThighRightCm
                && row.ThighLeftCm == command.ThighLeftCm
                && row.CalfRightCm == command.CalfRightCm
                && row.CalfLeftCm == command.CalfLeftCm
                && row.ChestSkinfoldMm == command.ChestSkinfoldMm
                && row.AbdomenSkinfoldMm == command.AbdomenSkinfoldMm
                && row.ThighSkinfoldMm == command.ThighSkinfoldMm
                && row.Note == command.Note);
    }
}
