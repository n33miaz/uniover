using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Persistence;

namespace UniOver.Modules.Devices.Features.ConnectSessions;

/// <param name="AgentId">O computador que saiu desta instalação; nulo enquanto a página espera.</param>
internal sealed record ConnectSessionView(bool Expired, Guid? AgentId, string? AgentName);

/// <summary>As instalações abertas na página <c>/conectar</c>: criar, dar o bilhete, gastá-lo e ligar ao computador.</summary>
internal sealed class ConnectSessionStore(DevicesDbContext db, TimeProvider time, IOptions<DevicesModuleOptions> options)
{
    /// <summary>Uma instalação vencida há mais que isto é apagada quando outra começa: a tabela não cresce.</summary>
    private static readonly TimeSpan Retention = TimeSpan.FromDays(1);

    private PairingOptions Settings => options.Value.Pairing;

    public async Task<ConnectSession> CreateAsync(Guid userId, bool guest, string? ip, CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        var cutoff = now - Retention;
        await db.ConnectSessions.Where(s => s.ExpiresAt < cutoff).ExecuteDeleteAsync(cancellationToken);

        var session = ConnectSession.Create(userId, guest, ip, now, Settings.SessionValidity);
        db.ConnectSessions.Add(session);
        await db.SaveChangesAsync(cancellationToken);
        return session;
    }

    /// <summary>O estado para a página que começou a instalação; nulo quando ela não existe ou é de outra conta.</summary>
    public async Task<ConnectSessionView?> ReadAsync(Guid id, Guid userId, CancellationToken cancellationToken)
    {
        var row = await (
            from s in db.ConnectSessions.AsNoTracking()
            join a in db.Agents on s.AgentId equals (Guid?)a.Id into agents
            from a in agents.DefaultIfEmpty()
            where s.Id == id && s.UserId == userId
            select new { s.ExpiresAt, s.AgentId, Name = a == null ? null : a.Name }).SingleOrDefaultAsync(cancellationToken);
        return row is null ? null : new ConnectSessionView(time.GetUtcNow() >= row.ExpiresAt, row.AgentId, row.Name);
    }

    /// <summary>Um bilhete novo (o anterior deixa de valer); nulo quando a instalação não é da conta, venceu ou já tem computador.</summary>
    public async Task<string?> IssueTicketAsync(Guid id, Guid userId, CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        var (ticket, hash) = DeviceSecrets.NewDeviceCode();
        DateTimeOffset? expires = now + Settings.TicketValidity;
        var updated = await db.ConnectSessions
            .Where(s => s.Id == id && s.UserId == userId && s.LinkedAt == null && s.ExpiresAt > now)
            .ExecuteUpdateAsync(
                s => s.SetProperty(x => x.TicketHash, hash).SetProperty(x => x.TicketExpiresAt, expires), cancellationToken);
        return updated == 1 ? ticket : null;
    }

    /// <summary>Gasta o bilhete: de duas chamadas com o mesmo, só uma recebe a instalação.</summary>
    public async Task<ConnectSession?> RedeemTicketAsync(string? ticket, CancellationToken cancellationToken)
    {
        if (DeviceSecrets.HashDeviceCode(ticket) is not { } hash)
        {
            return null;
        }

        var now = time.GetUtcNow();
        var session = await db.ConnectSessions.AsNoTracking().SingleOrDefaultAsync(s => s.TicketHash == hash, cancellationToken);
        if (session is null)
        {
            return null;
        }

        var spent = await db.ConnectSessions
            .Where(s => s.Id == session.Id && s.TicketHash == hash && s.TicketExpiresAt > now && s.LinkedAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(x => x.TicketHash, (byte[]?)null), cancellationToken);
        return spent == 1 ? session : null;
    }

    /// <summary>
    /// As instalações abertas da conta na mesma rede em que o computador pediu o código. É a prova de que quem lê o QR está
    /// instalando um computador ali, e não abrindo o código que outra pessoa mandou.
    /// </summary>
    public async Task<IReadOnlyList<Guid>> NearbyAsync(Guid userId, string? computerIp, CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        var open = await db.ConnectSessions.AsNoTracking()
            .Where(s => s.UserId == userId && s.LinkedAt == null && s.ExpiresAt > now)
            .Select(s => new { s.Id, s.Ip })
            .ToListAsync(cancellationToken);
        return [.. open.Where(s => ConnectSession.SameNetwork(s.Ip, computerIp)).Select(s => s.Id)];
    }

    /// <summary>De onde o computador pediu o código, como a trilha anotou.</summary>
    public Task<string?> ComputerIpAsync(Guid pairingId, CancellationToken cancellationToken) =>
        db.PairingAudit.AsNoTracking()
            .Where(a => a.PairingId == pairingId && a.Event == PairingEvents.Started)
            .Select(a => a.Ip)
            .FirstOrDefaultAsync(cancellationToken);

    /// <summary>Liga a instalação ao computador, uma vez, na transação de quem chama.</summary>
    public async Task<bool> LinkAsync(Guid id, Guid agentId, CancellationToken cancellationToken)
    {
        DateTimeOffset? now = time.GetUtcNow();
        return await db.ConnectSessions
            .Where(s => s.Id == id && s.LinkedAt == null)
            .ExecuteUpdateAsync(
                s => s.SetProperty(x => x.LinkedAt, now).SetProperty(x => x.AgentId, (Guid?)agentId), cancellationToken) == 1;
    }
}
