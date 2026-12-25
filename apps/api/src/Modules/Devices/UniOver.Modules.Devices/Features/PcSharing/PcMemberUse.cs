using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.Modules.Devices.Persistence;

namespace UniOver.Modules.Devices.Features.PcSharing;

/// <summary>
/// Writes when a member last used the shared PC, for its owner to see. The path is the one of the mouse, so each access is written at most
/// once in <see cref="PcSharingOptions.UseMinutes"/>, and a failure never stops the command.
/// </summary>
internal sealed partial class PcMemberUse(TimeProvider time, IOptions<DevicesModuleOptions> options, ILogger<PcMemberUse> logger)
{
    private readonly object _gate = new();
    private readonly Dictionary<(Guid User, Guid Agent), DateTimeOffset> _written = [];

    public async Task RecordAsync(DevicesDbContext db, Guid userId, Guid agentId, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);

        var now = time.GetUtcNow();
        if (!TryBegin(userId, agentId, now))
        {
            return;
        }

        try
        {
            await db.PcMembers.Where(m => m.AgentId == agentId && m.UserId == userId)
                .ExecuteUpdateAsync(set => set.SetProperty(m => m.LastUsedAt, now), cancellationToken);
        }
#pragma warning disable CA1031 // The date is only information for the owner: the command goes on without it.
        catch (Exception ex) when (ex is not OperationCanceledException)
#pragma warning restore CA1031
        {
            LogNotWritten(ex.GetType().Name);
        }
    }

    /// <summary>The access ended: if it comes back, its first use is written right away.</summary>
    public void Forget(Guid userId, Guid agentId)
    {
        lock (_gate)
        {
            _written.Remove((userId, agentId));
        }
    }

    private bool TryBegin(Guid userId, Guid agentId, DateTimeOffset now)
    {
        lock (_gate)
        {
            if (_written.TryGetValue((userId, agentId), out var last) && now - last < options.Value.PcSharing.UseInterval)
            {
                return false;
            }

            foreach (var old in _written.Where(w => now - w.Value >= options.Value.PcSharing.UseInterval).Select(w => w.Key).ToList())
            {
                _written.Remove(old);
            }

            _written[(userId, agentId)] = now;
            return true;
        }
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "O último uso de um computador compartilhado não foi gravado ({Error}).")]
    private partial void LogNotWritten(string error);
}
