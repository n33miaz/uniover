using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Routing;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Vacuum.Domain;

namespace UniOver.Modules.Vacuum.Features;

/// <param name="Owned">Whether the robot is of the account that asks.</param>
/// <param name="Hash">What the app calculated for this robot in this account. Only in an own one.</param>
/// <param name="Carriers">The PCs of the holder with the key of this robot. Only in an own one.</param>
/// <param name="Until">The first instant without a received robot; absent with no end.</param>
/// <param name="SharedBy">Who holds a received robot.</param>
internal sealed record VacuumRobotResponse(
    Guid Id,
    string Name,
    bool Owned,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Hash = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<VacuumCarrierResponse>? Carriers = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] DateTimeOffset? Until = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] Guid? SharedBy = null)
{
    public static VacuumRobotResponse Of(VacuumRobot robot, ILookup<Guid, VacuumCarrierResponse> carriers) =>
        new(robot.Id, robot.Name, Owned: true, robot.Hash, [.. carriers[robot.Id]]);

    public static VacuumRobotResponse Of(VacuumReach reach, ILookup<Guid, VacuumCarrierResponse> carriers) =>
        reach.Owned
            ? Of(reach.Robot, carriers)
            : new(reach.Robot.Id, reach.Robot.Name, Owned: false, Until: reach.Until, SharedBy: reach.Robot.OwnerId);
}

internal sealed record VacuumRobotsResponse(IReadOnlyList<VacuumRobotResponse> Robots);

internal sealed record VacuumRobotRequest(string? Name, string? Hash);

internal sealed record VacuumRobotNameRequest(string? Name);

internal static class VacuumEndpoints
{
    /// <summary>Every route asks for <c>module:vacuum</c>. Who received a robot only lists, reads and commands it.</summary>
    public static void MapVacuum(this IEndpointRouteBuilder group)
    {
        group.MapGet("/robots", ListAsync)
            .RequireAuthorization(VacuumAccess.Policy)
            .Produces<VacuumRobotsResponse>();
        group.MapPost("/robots", AddAsync)
            .RequireAuthorization(VacuumAccess.Policy)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces<VacuumRobotResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
        group.MapPatch("/robots/{id:guid}", RenameAsync)
            .RequireAuthorization(VacuumAccess.Policy)
            .AddEndpointFilter<VacuumHolderFilter>()
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
        group.MapDelete("/robots/{id:guid}", RemoveAsync)
            .RequireAuthorization(VacuumAccess.Policy)
            .AddEndpointFilter<VacuumHolderFilter>()
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
        group.MapVacuumCarriers();
    }

    private static async Task<IResult> ListAsync(
        ICurrentUser current, VacuumRobots robots, VacuumCarriers carriers, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return Unauthenticated();
        }

        var pcs = await carriers.ListAsync(userId, cancellationToken);
        return TypedResults.Ok(new VacuumRobotsResponse(
            [.. (await robots.ReachableAsync(userId, cancellationToken)).Select(reach => VacuumRobotResponse.Of(reach, pcs))]));
    }

    private static async Task<IResult> AddAsync(
        VacuumRobotRequest request, ICurrentUser current, IAccessGrants grants, VacuumRobots robots, VacuumCarriers carriers,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return Unauthenticated();
        }

        // Who only receives the module from a family uses the robots of others and has none.
        if (!await grants.HasOwnAsync(userId, VacuumAccess.Module, cancellationToken))
        {
            return Results.Problem(statusCode: StatusCodes.Status403Forbidden, title: "Sua conta não pode conectar um robô.");
        }

        if (VacuumRobot.CleanName(request.Name) is not { } name)
        {
            return InvalidName();
        }

        if (!VacuumRobot.IsHash(request.Hash))
        {
            return Invalid("hash", "Informe o resumo que o app calculou para o robô.");
        }

        return await robots.AddAsync(userId, name, request.Hash!, cancellationToken) is { } robot
            ? TypedResults.Ok(VacuumRobotResponse.Of(robot, await carriers.ListAsync(userId, cancellationToken)))
            : Results.Problem(
                statusCode: StatusCodes.Status409Conflict,
                title: $"Sua conta já tem {VacuumRobot.MaxPerAccount} robôs. Remova um para conectar outro.");
    }

    private static async Task<IResult> RenameAsync(
        Guid id, VacuumRobotNameRequest request, ICurrentUser current, VacuumRobots robots, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return Unauthenticated();
        }

        return VacuumRobot.CleanName(request.Name) is { } name
            ? Answer(await robots.RenameAsync(userId, id, name, cancellationToken))
            : InvalidName();
    }

    private static async Task<IResult> RemoveAsync(Guid id, ICurrentUser current, VacuumRobots robots, CancellationToken cancellationToken) =>
        current.UserId is { } userId ? Answer(await robots.RemoveAsync(userId, id, cancellationToken)) : Unauthenticated();

    private static IResult Answer(bool found) =>
        found ? TypedResults.NoContent() : Results.Problem(statusCode: StatusCodes.Status404NotFound, title: "Robô não encontrado.");

    internal static IResult Unauthenticated() =>
        Results.Problem(statusCode: StatusCodes.Status401Unauthorized, title: "Sessão inválida ou expirada.");

    private static ProblemHttpResult InvalidName() =>
        Invalid("name", $"Informe um nome de até {VacuumRobot.NameMaxLength} caracteres, sem caracteres invisíveis.");

    internal static ProblemHttpResult Invalid(string field, string message) =>
        ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]>(StringComparer.Ordinal) { [field] = [message] });
}
