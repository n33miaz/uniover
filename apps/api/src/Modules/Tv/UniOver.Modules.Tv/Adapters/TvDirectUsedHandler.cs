using System.Text.RegularExpressions;
using UniOver.BuildingBlocks.Messaging;
using UniOver.Modules.Devices.Contracts.PcControl;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.Modules.Tv.Adapters;

/// <summary>
/// Grava na trilha da TV o uso do canal direto que o Devices avisou pela outbox: uma linha na abertura e, no fechamento, uma para a soma
/// das teclas e outra para a dos textos. Direto no banco (sem a fila em memória dos comandos): a outbox só dá a entrega por feita
/// depois deste <c>SaveChanges</c>. A entrega é "pelo menos uma vez", e o inbox (o id do evento, gravado no mesmo salvamento das linhas)
/// faz a reentrega não duplicar nada. O teto diário por usuário vale como nos outros caminhos da trilha.
/// </summary>
internal sealed partial class TvDirectUsedHandler(TvDbContext context, TimeProvider time)
    : IdempotentEventHandler<TvDbContext, TvDirectUsed>(context, time)
{
    /// <summary>Nome estável do consumidor (parte da chave do inbox): trocar o nome reaplicaria os eventos já gravados.</summary>
    public const string Consumer = "tv.direct-use-trail";

    protected override string ConsumerName => Consumer;

    protected override async Task ApplyAsync(TvDirectUsed integrationEvent, TvDbContext context, CancellationToken cancellationToken)
    {
        foreach (var entry in EntriesFor(integrationEvent))
        {
            await EfCommandAudit.StageAsync(context, entry, cancellationToken);
        }
    }

    /// <summary>
    /// As linhas da trilha de um aviso, com o instante dele (não o da entrega, que pode vir bem depois). Do texto, só quantos pedidos
    /// (nunca o conteúdo, que pode ser uma senha, nem o tamanho).
    /// </summary>
    internal static IReadOnlyList<CommandAuditEntry> EntriesFor(TvDirectUsed use)
    {
        ArgumentNullException.ThrowIfNull(use);

        var client = new ClientInfo(use.Ip, use.UserAgent);
        if (string.Equals(use.Reason, TvDirectUsed.OpenedReason, StringComparison.Ordinal))
        {
            return [Entry(use, TvCommandNames.Key, "via=direct opened", client)];
        }

        // Só o motivo do contrato (letras e `_`): o que veio do agente nunca entra na trilha como texto livre.
        var reason = !string.IsNullOrEmpty(use.Reason) && ReasonPattern().IsMatch(use.Reason) ? use.Reason : "closed";
        var entries = new List<CommandAuditEntry>(2);
        if (use.Keys > 0)
        {
            entries.Add(Entry(use, TvCommandNames.Key, $"via=direct count={use.Keys} reason={reason}", client));
        }

        if (use.Texts > 0)
        {
            entries.Add(Entry(use, TvCommandNames.Text, $"via=direct count={use.Texts} reason={reason}", client));
        }

        return entries;
    }

    private static CommandAuditEntry Entry(TvDirectUsed use, string command, string detail, ClientInfo client) =>
        CommandAuditEntry.Create(use.UserId, use.AgentSlug, command, detail, ok: true, errorCode: null, latencyMs: null, client, use.OccurredAt, use.TvId);

    [GeneratedRegex("\\A[a-z_]{1,20}\\z", RegexOptions.CultureInvariant)]
    private static partial Regex ReasonPattern();
}
