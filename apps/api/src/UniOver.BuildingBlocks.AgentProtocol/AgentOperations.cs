namespace UniOver.BuildingBlocks.AgentProtocol;

/// <summary>
/// The id of one touch (<c>operationId</c>): made by the app, repeated by the browser when it sends the same request again, and passed on to
/// the agent, which does it once. It never carries text, a key or a coordinate.
/// </summary>
public static class AgentOperations
{
    /// <summary>The header of the request.</summary>
    public const string Header = "X-Operation-Id";

    /// <summary>
    /// The agent that declares it does the same operation once and answers both, and takes the field in the commands of the TV and in the
    /// scroll. The schema of an older one is closed: with the field it would refuse the whole message.
    /// </summary>
    public const string OnceCapability = "command.once.v1";

    private const int MinLength = 8;
    private const int MaxLength = 40;

    /// <summary>The format of the contract: 8 to 40 letters, digits, "_" and "-". Anything else (free text) is dropped.</summary>
    public static bool IsValid(string? value) =>
        value is { Length: >= MinLength and <= MaxLength }
        && value.All(c => c is (>= 'A' and <= 'Z') or (>= 'a' and <= 'z') or (>= '0' and <= '9') or '_' or '-');
}
