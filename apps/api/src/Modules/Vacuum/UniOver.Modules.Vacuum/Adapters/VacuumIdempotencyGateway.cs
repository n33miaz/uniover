using UniOver.BuildingBlocks.Persistence;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Vacuum.Persistence;

namespace UniOver.Modules.Vacuum.Adapters;

/// <summary>
/// The bridge between the port of the HTTP idempotency filter (without EF) and the store in the schema of this module.
/// </summary>
internal sealed class VacuumIdempotencyGateway(IIdempotencyStore<VacuumDbContext> store) : IIdempotencyGateway<VacuumDbContext>
{
    public async Task<IdempotencyGatewayResult> TryBeginAsync(
        Guid userId, Guid key, string method, string route, byte[] requestHash, CancellationToken cancellationToken)
    {
        var result = await store.TryBeginAsync(userId, key, method, route, requestHash, cancellationToken);
        var outcome = result.Outcome switch
        {
            IdempotencyBeginOutcome.Started => IdempotencyGatewayOutcome.Started,
            IdempotencyBeginOutcome.Completed => IdempotencyGatewayOutcome.Completed,
            _ => IdempotencyGatewayOutcome.InProgress,
        };
        var existing = result.Existing is { } record
            ? new IdempotencyGatewayEntry(record.Method, record.Route, record.RequestHash, record.StatusCode,
                record.ResponseBody, record.ContentType, record.Location)
            : null;
        return new IdempotencyGatewayResult(outcome, existing, result.LeaseId);
    }

    public Task CompleteAsync(
        Guid userId, Guid key, Guid leaseId, int statusCode, string? responseBody, string? contentType, string? location,
        CancellationToken cancellationToken) =>
        store.CompleteAsync(userId, key, leaseId, statusCode, responseBody, contentType, location, cancellationToken);

    public Task ReleaseAsync(Guid userId, Guid key, Guid leaseId, CancellationToken cancellationToken) =>
        store.ReleaseAsync(userId, key, leaseId, cancellationToken);
}
