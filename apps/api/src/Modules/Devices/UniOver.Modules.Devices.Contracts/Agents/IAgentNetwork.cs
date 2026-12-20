namespace UniOver.Modules.Devices.Contracts.Agents;

/// <summary>
/// Where a connected agent sits on the network, as the API sees it: only a yes/no against an address, never the address
/// itself, so no module learns where a PC is.
/// </summary>
public interface IAgentNetwork
{
    /// <summary>
    /// Is the live session of <paramref name="agentId"/> on the same network as <paramref name="callerIp"/> (same public IPv4
    /// address, same /64 prefix on IPv6)? False without a session, without a known address, or without <paramref name="callerIp"/>.
    /// </summary>
    bool IsOnSameNetwork(string agentId, string? callerIp);
}
