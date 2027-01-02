using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.Modules.Climate.Domain;
using UniOver.Modules.Climate.Infrastructure;
using UniOver.Modules.Climate.Persistence;

namespace UniOver.Modules.Climate.Features;

internal enum ClimateOutcome
{
    Done,
    NotFound,
    TokenRefused,

    /// <summary>The account has not accepted the terms of the maker.</summary>
    TermsPending,

    /// <summary>The server has no key to protect a token with: nothing was sent to the maker nor stored.</summary>
    KeyUnavailable,

    Offline,
    NotSupported,
    Busy,
    Failed,
}

internal sealed record ClimateResult(ClimateOutcome Outcome, ClimateUnitResponse? Unit = null, TimeSpan RetryAfter = default);

/// <summary>O que aconteceu com cada aparelho ao desligar todos.</summary>
internal static class OffResults
{
    public const string Off = "off";
    public const string Already = "already";
    public const string Offline = "offline";
    public const string Failed = "failed";
}

/// <summary>
/// As leituras, os comandos e a conexão de uma conta. A conta vem sempre da sessão: um id de aparelho só é procurado entre os
/// dela e os que ela recebe (<see cref="ClimateFamily"/>). A memória, a fila e a pausa são as de quem conectou o aparelho, seja quem
/// for que o use.
/// </summary>
internal sealed class ClimateService(
    ClimateDbContext db,
    IClimateProvider provider,
    ClimateAccounts accounts,
    ClimateFamily family,
    ClimateTokenKeys keys,
    IOptions<ClimateModuleOptions> options,
    TimeProvider time)
{
    /// <summary>O tempo que o aparelho leva para aceitar outra mudança depois de ligar, o mesmo da integração oficial.</summary>
    private static readonly TimeSpan AfterPowerOn = TimeSpan.FromSeconds(2);

    private static readonly Dictionary<string, object?> PowerOff = new() { [ClimateCatalog.Power] = false };

    public async Task<ClimateUnitsResponse> ReadAsync(Guid userId, CancellationToken cancellationToken)
    {
        var (own, received) = (ClimateConnections.None, new List<string>());
        var units = new List<ClimateUnitResponse>();
        foreach (var reach in await family.OfAsync(userId, cancellationToken))
        {
            var (connection, known) = await ReadHolderAsync(reach.HolderId, cancellationToken);
            if (reach.IsOwn)
            {
                own = connection;
            }
            else
            {
                received.Add(connection);
            }

            var now = time.GetUtcNow();
            units.AddRange(known.Where(u => reach.Covers(u.Id, now)).Select(reach.Describe));
        }

        return new(own == ClimateConnections.None ? OfReceived(received) : own, units);
    }

    /// <summary>A token that was refused is a matter of the holder: who received only sees that the maker does not answer.</summary>
    private static string OfReceived(List<string> connections) =>
        connections.Contains(ClimateConnections.Ok) ? ClimateConnections.Ok
        : connections.Exists(c => c != ClimateConnections.None) ? ClimateConnections.Busy
        : ClimateConnections.None;

    /// <summary>What is known of every unit of a connection, read again when it is old. Not an answer: it does not look at who asks.</summary>
    public async Task<(string Connection, IReadOnlyList<KnownUnit> Units)> ReadHolderAsync(Guid holderId, CancellationToken cancellationToken)
    {
        var memory = accounts.Of(holderId);
        using var turn = await memory.EnterAsync(cancellationToken);
        await RefreshAsync(memory, holderId, cancellationToken);
        return (memory.Connection, memory.Units);
    }

    /// <summary>Confere o token com o fabricante antes de o guardar: um token que não vale nunca é gravado.</summary>
    /// <param name="countries">Where the account may be, in the order to try. Only a refusal leads to the next one.</param>
    public async Task<ClimateResult> ConnectAsync(
        Guid userId, string token, IReadOnlyList<string> countries, CancellationToken cancellationToken)
    {
        if (!countries.Any(provider.CanServe))
        {
            return new(ClimateOutcome.TokenRefused);
        }

        var memory = accounts.Of(userId);
        using var turn = await memory.EnterAsync(cancellationToken);

        // The turn may have taken long: the module may have been taken away meanwhile, and the token must not outlive it.
        if (!await family.HoldsAsync(userId, cancellationToken))
        {
            return new(ClimateOutcome.NotFound);
        }

        if (IsBusy(memory))
        {
            return Busy(memory);
        }

        if (await keys.ForWritingAsync(cancellationToken) is not { } key)
        {
            return new(ClimateOutcome.KeyUnavailable);
        }

        var now = time.GetUtcNow();
        var connection = await db.Connections.SingleOrDefaultAsync(c => c.UserId == userId, cancellationToken);
        var clientId = connection?.ClientId ?? $"uniover-{Guid.NewGuid()}";
        var (country, listed) = await FindAsync(token, countries, clientId, cancellationToken);
        if (listed.Status != ClimateStatus.Ok)
        {
            // O que já estava gravado continua valendo: a próxima leitura diz como a conta está.
            memory.FreshUntil = default;
            return listed.Status switch
            {
                ClimateStatus.TokenRefused => new(ClimateOutcome.TokenRefused),
                ClimateStatus.TermsPending => new(ClimateOutcome.TermsPending),
                _ => Refusal(memory, listed.Status),
            };
        }

        if (connection is null)
        {
            connection = new ClimateConnection { UserId = userId, ClientId = clientId, CreatedAt = now };
            db.Connections.Add(connection);
        }

        connection.Country = country;
        connection.Token = ClimateTokenKeys.Protect(key, userId, token);
        connection.UpdatedAt = now;
        await db.SaveChangesAsync(cancellationToken);
        memory.Forget();
        return new(ClimateOutcome.Done);
    }

    /// <summary>The first country whose answer is not a refusal; with none, the last refusal.</summary>
    private async Task<(string Country, ClimateFetch<IReadOnlyList<ListedUnit>> Listed)> FindAsync(
        string token, IReadOnlyList<string> countries, string clientId, CancellationToken cancellationToken)
    {
        var at = 0;
        while (true)
        {
            var listed = await provider.ListAsync(new ClimateAccount(token, countries[at], clientId), cancellationToken);
            if (listed.Status != ClimateStatus.TokenRefused || at == countries.Count - 1)
            {
                return (countries[at], listed);
            }

            at++;
        }
    }

    public async Task DisconnectAsync(Guid userId, CancellationToken cancellationToken)
    {
        var memory = accounts.Of(userId);
        using var turn = await memory.EnterAsync(cancellationToken);
        await db.Connections.Where(c => c.UserId == userId).ExecuteDeleteAsync(cancellationToken);
        memory.Forget();
    }

    /// <param name="changes">O valor novo de cada controle, pelo id. O pedido vale inteiro ou é recusado antes de qualquer comando.</param>
    public async Task<ClimateResult> CommandAsync(
        Guid userId, Guid unitId, IReadOnlyDictionary<string, object?> changes, CancellationToken cancellationToken)
    {
        // Antes de qualquer outra resposta: o aparelho de outra conta é igual a um que não existe.
        var found = await db.Units.Where(u => u.Id == unitId).Select(u => (Guid?)u.UserId).SingleOrDefaultAsync(cancellationToken);
        if (found is not { } holderId || await ReachAsync(userId, holderId, unitId, cancellationToken) is null)
        {
            return new(ClimateOutcome.NotFound);
        }

        var memory = accounts.Of(holderId);
        using var turn = await memory.EnterAsync(cancellationToken);

        // The turn may have taken long: what was received may have ended meanwhile.
        if (await ReachAsync(userId, holderId, unitId, cancellationToken) is not { } reach)
        {
            return new(ClimateOutcome.NotFound);
        }

        if (IsBusy(memory))
        {
            return Busy(memory);
        }

        var unit = Find(memory, unitId);
        if (unit is null)
        {
            memory.FreshUntil = default;
            await RefreshAsync(memory, holderId, cancellationToken);
            unit = Find(memory, unitId);
        }

        if (unit is null)
        {
            return IsBusy(memory) ? Busy(memory)
                : new(memory.Connection is ClimateConnections.Ok or ClimateConnections.None ? ClimateOutcome.NotFound : ClimateOutcome.Failed);
        }

        if (await OpenAsync(holderId, cancellationToken) is not { } account)
        {
            return new(ClimateOutcome.Failed);
        }

        // O modo decide a faixa de temperatura: uma leitura velha não serve para conferir o pedido.
        if (!unit.Online || unit.Profile is null || time.GetUtcNow() >= memory.FreshUntil)
        {
            (var status, unit) = await ReadUnitAsync(account, new ListedUnit(unit.MakerId, unit.Name), unit.Id, unit, cancellationToken);
            memory.Replace(unit);
            if (status != ClimateStatus.Ok)
            {
                return Refusal(memory, status);
            }
        }

        if (unit.Profile is not { } profile || ClimateRules.Plan(profile, unit.State, changes) is not { } orders)
        {
            return new(ClimateOutcome.NotSupported);
        }

        // Até a leitura do fim, o que se sabia deste aparelho não vale: uma falha no meio faz a próxima leitura ir ao fabricante.
        var freshUntil = memory.FreshUntil;
        memory.FreshUntil = default;
        foreach (var order in orders)
        {
            if (!reach.Covers(unitId, time.GetUtcNow()))
            {
                return new(ClimateOutcome.NotFound);
            }

            var sent = await provider.SendAsync(account, unit.MakerId, order, cancellationToken);
            if (sent != ClimateStatus.Ok)
            {
                return Refusal(memory, sent);
            }

            if (order.TurnsOn && orders.Count > 1)
            {
                await Task.Delay(AfterPowerOn, time, cancellationToken);
            }
        }

        var read = await provider.StateAsync(account, unit.MakerId, profile, cancellationToken);
        if (read.Value is not { } state)
        {
            return Refusal(memory, read.Status);
        }

        unit = unit with { State = state, ReadAt = time.GetUtcNow() };
        memory.Replace(unit);
        memory.FreshUntil = freshUntil;
        return new(ClimateOutcome.Done, reach.Describe(unit));
    }

    private async Task<ClimateReach?> ReachAsync(Guid userId, Guid holderId, Guid unitId, CancellationToken cancellationToken) =>
        (await family.OfAsync(userId, cancellationToken)).FirstOrDefault(r => r.HolderId == holderId && r.Covers(unitId, time.GetUtcNow()));

    /// <summary>
    /// Desliga, um por um, os aparelhos que a conta usa e que estão ligados. Lê uma vez, antes de tudo, e não tenta de novo: quando o
    /// fabricante pede uma pausa ou recusa o token, os que faltam falham sem nenhuma chamada.
    /// </summary>
    /// <returns>O resultado de cada aparelho, ou a recusa quando não foi possível ler nenhum.</returns>
    public async Task<(ClimateResult? Refusal, IReadOnlyList<ClimateUnitOffResponse> Units)> TurnAllOffAsync(
        Guid userId, CancellationToken cancellationToken)
    {
        ClimateResult? refusal = null;
        var answered = false;
        var units = new List<ClimateUnitOffResponse>();
        foreach (var reach in await family.OfAsync(userId, cancellationToken))
        {
            var (refused, results) = await TurnOffAsync(reach, cancellationToken);
            refusal ??= refused;
            answered |= refused is null && results.Count > 0;
            units.AddRange(results);
        }

        return refusal is null || answered ? (null, units) : (refusal, []);
    }

    /// <returns>When the units could not be read, the refusal and the ones known from before, as failed.</returns>
    private async Task<(ClimateResult? Refusal, IReadOnlyList<ClimateUnitOffResponse> Units)> TurnOffAsync(
        ClimateReach reach, CancellationToken cancellationToken)
    {
        var memory = accounts.Of(reach.HolderId);
        using var turn = await memory.EnterAsync(cancellationToken);
        await RefreshAsync(memory, reach.HolderId, cancellationToken);
        if (memory.Connection is not (ClimateConnections.Ok or ClimateConnections.None))
        {
            return (
                IsBusy(memory) ? Busy(memory) : new(ClimateOutcome.Failed),
                [.. memory.Units.Where(u => reach.Covers(u.Id, time.GetUtcNow())).Select(u => new ClimateUnitOffResponse(u.Id.ToString(), OffResults.Failed))]);
        }

        if (memory.Units.Count == 0 || await OpenAsync(reach.HolderId, cancellationToken) is not { } account)
        {
            return (null, []);
        }

        // Como em um comando só: uma falha no meio faz a próxima leitura ir ao fabricante.
        memory.FreshUntil = default;
        var (stopped, refused) = (false, false);
        var results = new List<ClimateUnitOffResponse>();
        foreach (var unit in memory.Units.Where(u => reach.Covers(u.Id, time.GetUtcNow())))
        {
            var result = OffResults.Failed;
            if (!unit.Online)
            {
                result = OffResults.Offline;
            }
            else if (unit.State[ClimateCatalog.Power] is false)
            {
                result = OffResults.Already;
            }
            else if (!stopped && unit.Profile is { } profile && ClimateRules.Plan(profile, unit.State, PowerOff) is [var order])
            {
                var sent = await provider.SendAsync(account, unit.MakerId, order, cancellationToken);
                if (sent == ClimateStatus.Ok)
                {
                    result = OffResults.Off;
                    memory.Replace(unit with { State = unit.State.TurnedOff(), ReadAt = time.GetUtcNow() });
                }
                else
                {
                    result = Refusal(memory, sent).Outcome == ClimateOutcome.Offline ? OffResults.Offline : OffResults.Failed;
                    refused = true;
                    stopped = sent is ClimateStatus.Busy or ClimateStatus.TokenRefused;
                }
            }

            results.Add(new(unit.Id.ToString(), result));
        }

        if (!refused)
        {
            memory.FreshUntil = time.GetUtcNow().AddSeconds(options.Value.CacheSeconds);
        }

        return (null, results);
    }

    private async Task RefreshAsync(ClimateAccountMemory memory, Guid userId, CancellationToken cancellationToken)
    {
        if (time.GetUtcNow() < memory.FreshUntil)
        {
            return;
        }

        if (!await db.Connections.AnyAsync(c => c.UserId == userId, cancellationToken))
        {
            memory.Set(ClimateConnections.None, []);
        }
        else if (IsBusy(memory))
        {
            return;
        }
        else if (await OpenAsync(userId, cancellationToken) is { } account)
        {
            await ReadAllAsync(memory, userId, account, cancellationToken);
        }
        else
        {
            // The maker did not refuse this token: no key of the server opens it. The log says the remedy, and the next reading tries again.
            memory.MarkBusy();
        }

        memory.FreshUntil = time.GetUtcNow().AddSeconds(options.Value.CacheSeconds);
    }

    private async Task ReadAllAsync(ClimateAccountMemory memory, Guid userId, ClimateAccount account, CancellationToken cancellationToken)
    {
        var listed = await provider.ListAsync(account, cancellationToken);
        if (listed.Value is not { } units)
        {
            // O contrato não tem outro nome para "o fabricante não respondeu": quem lê vê o último estado conhecido.
            if (Refusal(memory, listed.Status).Outcome != ClimateOutcome.Busy && listed.Status != ClimateStatus.TokenRefused)
            {
                memory.MarkBusy();
            }

            return;
        }

        var ids = await IdsAsync(userId, units, cancellationToken);
        var reads = await Task.WhenAll(units.Select(unit =>
            ReadUnitAsync(account, unit, ids[unit.MakerId], memory.Units.FirstOrDefault(u => u.MakerId == unit.MakerId), cancellationToken)));

        // Um aparelho fora do ar é só dele; excesso de chamadas e token recusado são da conta inteira.
        var ofAccount = reads.Select(r => r.Status).FirstOrDefault(s => s is ClimateStatus.Busy or ClimateStatus.TokenRefused);
        memory.Set(ClimateConnections.Ok, [.. reads.Select(r => r.Unit)]);
        if (ofAccount != ClimateStatus.Ok)
        {
            Refusal(memory, ofAccount);
        }
    }

    /// <summary>Lê um aparelho. Sem resposta, ele volta como foi visto por último e fora do ar; o perfil só é pedido uma vez.</summary>
    private async Task<(ClimateStatus Status, KnownUnit Unit)> ReadUnitAsync(
        ClimateAccount account, ListedUnit listed, Guid id, KnownUnit? known, CancellationToken cancellationToken)
    {
        var profile = known?.Profile;
        var status = ClimateStatus.Ok;
        if (profile is null)
        {
            (status, profile) = await provider.ProfileAsync(account, listed.MakerId, cancellationToken);
        }

        var state = profile is not null
            ? await provider.StateAsync(account, listed.MakerId, profile, cancellationToken)
            : new ClimateFetch<ClimateState>(status);
        return (state.Status, new KnownUnit(
            id,
            listed.MakerId,
            listed.Name,
            state.Value is not null || (state.Status == ClimateStatus.Busy && known is { Online: true }),
            profile,
            state.Value ?? known?.State ?? ClimateState.Unknown,
            state.Value is null && known is not null ? known.ReadAt : time.GetUtcNow()));
    }

    /// <summary>O id daqui de cada aparelho, criado na primeira vez que ele aparece na conta.</summary>
    private async Task<Dictionary<string, Guid>> IdsAsync(Guid userId, IReadOnlyList<ListedUnit> units, CancellationToken cancellationToken)
    {
        var known = await ReadIdsAsync(userId, cancellationToken);
        var added = units.Where(u => !known.ContainsKey(u.MakerId)).ToList();
        if (added.Count == 0)
        {
            return known;
        }

        var now = time.GetUtcNow();
        foreach (var unit in added)
        {
            // Duas instâncias podem ver o aparelho novo ao mesmo tempo (deploy): vale o id que assentou primeiro.
            await db.Database.ExecuteSqlAsync(
                $"INSERT INTO climate.units (id, user_id, maker_id, created_at) VALUES ({Guid.CreateVersion7()}, {userId}, {unit.MakerId}, {now}) ON CONFLICT (user_id, maker_id) DO NOTHING",
                cancellationToken);
        }

        return await ReadIdsAsync(userId, cancellationToken);
    }

    private Task<Dictionary<string, Guid>> ReadIdsAsync(Guid userId, CancellationToken cancellationToken) =>
        db.Units.AsNoTracking().Where(u => u.UserId == userId).ToDictionaryAsync(u => u.MakerId, u => u.Id, StringComparer.Ordinal, cancellationToken);

    /// <summary>A conta com o token aberto; nulo sem conexão ou quando nenhuma chave do servidor abre o token.</summary>
    private async Task<ClimateAccount?> OpenAsync(Guid userId, CancellationToken cancellationToken) =>
        await db.Connections.AsNoTracking().SingleOrDefaultAsync(c => c.UserId == userId, cancellationToken) is { } connection
        && await keys.OpenAsync(connection, cancellationToken) is { } token
            ? new ClimateAccount(token, connection.Country, connection.ClientId)
            : null;

    /// <summary>Guarda o que a recusa diz da conta e a traduz para quem pediu.</summary>
    private ClimateResult Refusal(ClimateAccountMemory memory, ClimateStatus status)
    {
        switch (status)
        {
            case ClimateStatus.Busy:
                memory.MarkBusy(time.GetUtcNow().AddSeconds(options.Value.BusySeconds));
                return Busy(memory);
            case ClimateStatus.TokenRefused:
                memory.Set(ClimateConnections.Refused, []);
                return new(ClimateOutcome.Failed);
            case ClimateStatus.Offline:
                return new(ClimateOutcome.Offline);
            case ClimateStatus.NotSupported:
                return new(ClimateOutcome.NotSupported);
            default:
                return new(ClimateOutcome.Failed);
        }
    }

    private bool IsBusy(ClimateAccountMemory memory) => time.GetUtcNow() < memory.BusyUntil;

    private ClimateResult Busy(ClimateAccountMemory memory) => new(ClimateOutcome.Busy, RetryAfter: memory.BusyUntil - time.GetUtcNow());

    private static KnownUnit? Find(ClimateAccountMemory memory, Guid id) => memory.Units.FirstOrDefault(u => u.Id == id);
}
