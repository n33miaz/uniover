using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.Modules.Tv.Features.TvLivre;

/// <summary>A espera, no banco, pelo estado que um pedido do TV Livre traz.</summary>
internal static class TvLivreStateWait
{
    /// <summary>De quanto em quanto tempo a espera olha o banco dentro da folga.</summary>
    private static readonly TimeSpan StatePollInterval = TimeSpan.FromMilliseconds(100);

    /// <summary>
    /// Espera o estado do pedido aparecer no banco. O agente o manda antes do resultado do comando, mas pode estar ligado a
    /// OUTRA instância da API, que é quem o recebe e o grava: por isso a espera olha o banco (<c>StateRequestId</c>) em vez de
    /// esperar um sinal em memória. Normalmente já está lá na primeira olhada; a folga só cobre uma ordem trocada. Sem estado
    /// dentro da folga a resposta segue com o que está guardado (<c>stateAt</c> mostra a idade).
    /// </summary>
    public static async Task WaitForStateAsync(
        TvDbContext db, TimeProvider time, Guid tvId, Guid requestId, CancellationToken cancellationToken)
    {
        var until = time.GetUtcNow() + TvLivreHandler.StateGrace;
        while (true)
        {
            if (await db.TvLivre.AsNoTracking().AnyAsync(e => e.TvId == tvId && e.StateRequestId == requestId, cancellationToken))
            {
                return;
            }

            if (time.GetUtcNow() >= until)
            {
                return;
            }

            await Task.Delay(StatePollInterval, time, cancellationToken);
        }
    }

    /// <summary>
    /// O estado deste pedido chegou dentro da folga e diz que o launcher está na TV. Sem o estado do pedido a resposta é
    /// não: o estado mais antigo não prova que o launcher ainda está lá.
    /// </summary>
    public static async Task<bool> LauncherConfirmedAsync(
        TvDbContext db, TimeProvider time, Guid tvId, Guid requestId, CancellationToken cancellationToken)
    {
        var until = time.GetUtcNow() + TvLivreHandler.StateGrace;
        while (true)
        {
            var entry = await db.TvLivre.AsNoTracking()
                .SingleOrDefaultAsync(e => e.TvId == tvId && e.StateRequestId == requestId, cancellationToken);
            if (entry is not null)
            {
                return TvLivreView.From(entry, available: true).Installed;
            }

            if (time.GetUtcNow() >= until)
            {
                return false;
            }

            await Task.Delay(StatePollInterval, time, cancellationToken);
        }
    }
}
