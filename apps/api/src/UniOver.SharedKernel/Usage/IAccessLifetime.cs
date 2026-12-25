namespace UniOver.SharedKernel.Usage;

/// <summary>
/// For how long an access token is good, from the one option that sets it. What is opened with a token (a direct channel) never
/// outlives it, so a source of the time of use knows how old the opening of something that has just ended can be.
/// </summary>
public interface IAccessLifetime
{
    TimeSpan Longest { get; }
}
