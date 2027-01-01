using System.Text.Json;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Features.PcSharing;

/// <summary>
/// The keys and buttons each member of a shared PC is holding through the API, with the message that releases each one. What goes by the
/// direct channel is released by the agent when the channel closes; this is for the rest, which the agent would only release by itself
/// after its own limit. In memory and of the instance; a PC that drops releases everything, so what was kept about it is forgotten.
/// </summary>
internal sealed class PcHeldInputs : IAgentPresenceListener
{
    private readonly object _gate = new();
    private readonly Dictionary<(Guid User, Guid Agent, string Input), Press> _held = [];

    /// <summary>Notes a command about to be sent. True when it holds something down. A release forgets nothing here.</summary>
    public bool Observe(Guid userId, Guid agentId, string slug, OutboundMessage message)
    {
        if (Read(message) is not var (field, input, pressed) || !pressed)
        {
            return false;
        }

        var release = field == "key"
            ? PcMessages.KeyFor(new PcKeyRequest(input, null, null, "UP"))
            : PcMessages.ClickFor(new PcClickRequest(input, "UP"));
        lock (_gate)
        {
            // From the same device that pressed: the PC only listens to a device its owner allowed. And from the same account, for the PC.
            _held[(userId, agentId, input)] = new(slug, PcMessages.WithOwnerOf(release, message) with { DeviceId = message.DeviceId, DeviceName = message.DeviceName });
        }

        return true;
    }

    /// <summary>
    /// The press that this release is about to undo, or <c>null</c>. It stays held until the PC confirms the release, so that the end
    /// of the access sends it again; then call what is returned. A press that came after this call is not forgotten by it.
    /// </summary>
    public Action? Releasing(Guid userId, Guid agentId, OutboundMessage message)
    {
        if (Read(message) is not (_, var input, false))
        {
            return null;
        }

        var key = (userId, agentId, input);
        Press? press;
        lock (_gate)
        {
            if (!_held.TryGetValue(key, out press))
            {
                return null;
            }
        }

        return () =>
        {
            lock (_gate)
            {
                if (_held.TryGetValue(key, out var current) && ReferenceEquals(current, press))
                {
                    _held.Remove(key);
                }
            }
        };
    }

    private static (string Field, string Input, bool Pressed)? Read(OutboundMessage message)
    {
        ArgumentNullException.ThrowIfNull(message);

        var field = message.Type switch
        {
            AgentMessageTypes.PcKeyV2 => "key",
            AgentMessageTypes.PcClickV1 => "button",
            _ => null,
        };
        if (field is null
            || !message.Body.TryGetProperty("action", out var action)
            || action.GetString() is not ("DOWN" or "UP")
            || message.Body.GetProperty(field).GetString() is not { } input)
        {
            return null;
        }

        return (field, input, action.GetString() == "DOWN");
    }

    /// <summary>What to send to release everything this account holds, in one PC or in all of them. It is forgotten here.</summary>
    public IReadOnlyList<(string Slug, OutboundMessage Release)> Take(Guid userId, Guid? agentId = null) =>
        TakeWhere(key => key.User == userId && (agentId is null || key.Agent == agentId));

    /// <summary>The PCs in which this account holds something.</summary>
    public IReadOnlyList<Guid> PcsOf(Guid userId)
    {
        lock (_gate)
        {
            return [.. _held.Keys.Where(k => k.User == userId).Select(k => k.Agent).Distinct()];
        }
    }

    /// <summary>The same for every member of a PC.</summary>
    public IReadOnlyList<(string Slug, OutboundMessage Release)> TakeOfPc(Guid agentId) => TakeWhere(key => key.Agent == agentId);

    private List<(string Slug, OutboundMessage Release)> TakeWhere(Func<(Guid User, Guid Agent, string Input), bool> match)
    {
        lock (_gate)
        {
            var found = _held.Where(h => match(h.Key)).ToList();
            found.ForEach(h => _held.Remove(h.Key));
            return [.. found.Select(h => (h.Value.Slug, h.Value.Release))];
        }
    }

    public void OnPresenceChanged(AgentPresenceInfo info)
    {
        ArgumentNullException.ThrowIfNull(info);
        if (info.Connected && info.HelloAt is not null)
        {
            return;
        }

        lock (_gate)
        {
            foreach (var key in _held.Where(h => h.Value.Slug == info.AgentId).Select(h => h.Key).ToList())
            {
                _held.Remove(key);
            }
        }
    }

    private sealed class Press(string slug, OutboundMessage release)
    {
        public string Slug => slug;

        public OutboundMessage Release => release;
    }
}
