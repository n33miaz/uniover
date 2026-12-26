using Microsoft.AspNetCore.Http;

namespace UniOver.BuildingBlocks.Web;

/// <summary>The key the client gives to a write, for a handler that ties its own effect to the request.</summary>
public static class IdempotencyKey
{
    internal const string Header = "Idempotency-Key";

    /// <summary>The key of the request, or null when it is missing or is not a UUID.</summary>
    public static Guid? Of(HttpRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        var values = request.Headers[Header];
        return values.Count == 1 && Guid.TryParseExact(values[0], "D", out var key) ? key : null;
    }
}
