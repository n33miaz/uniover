using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Vacuum.Persistence;

namespace UniOver.Modules.Vacuum.Features;

internal sealed record VacuumCarrierRequest(string? AgentId);

/// <param name="TransferId">The delivery, which the seal of the key names.</param>
/// <param name="PublicKey">The key that the PC made for this delivery: an uncompressed P-256 point, in base64.</param>
internal sealed record VacuumDeliveryResponse(Guid TransferId, string PublicKey);

/// <param name="TransferId">The delivery that the PC opened for this robot. It serves once.</param>
/// <param name="Sealed">The key of the robot, sealed by the app to the key of the delivery.</param>
internal sealed record VacuumKeyRequest(Guid? TransferId, string? Sealed);

/// <param name="Value">A word of the options, true or false; absent in an action.</param>
internal sealed record VacuumCommandRequest(string? Control, JsonElement? Value = null);

internal sealed record VacuumOptionResponse(string Id, string Label);

/// <summary>A control as the PC sends it (<c>vacuum.state.v1</c>), with the same fields absent.</summary>
internal sealed record VacuumControlResponse(string Id, string Kind, string Place, string Label)
{
    /// <summary>Absent in an action; null when the robot did not say.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public JsonElement Value { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<VacuumOptionResponse>? Options { get; init; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Unit { get; init; }
}

internal sealed record VacuumStateResponse(IReadOnlyList<VacuumControlResponse> Controls);

/// <param name="Outcome"><c>done</c>, with the controls read after it, or <c>uncertain</c>: the robot may have received the command.</param>
internal sealed record VacuumCommandResponse(
    string Outcome,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<VacuumControlResponse>? Controls = null);

internal static partial class VacuumCarrierEndpoints
{
    public static void MapVacuumCarriers(this IEndpointRouteBuilder group)
    {
        group.MapPost("/robots/{id:guid}/carriers", BeginAsync).ForPcs()
            .AddEndpointFilter<VacuumHolderFilter>()
            .Produces<VacuumDeliveryResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest);
        group.MapPut("/robots/{id:guid}/carriers/{agentId}/key", GiveAsync).ForPcs()
            .AddEndpointFilter<VacuumHolderFilter>()
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status400BadRequest);
        group.MapDelete("/robots/{id:guid}/carriers/{agentId}", TakeAsync)
            .RequireAuthorization(VacuumAccess.Policy)
            .AddEndpointFilter<VacuumHolderFilter>()
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
        group.MapGet("/robots/{id:guid}/state", ReadAsync).ForPcs()
            .Produces<VacuumStateResponse>();
        group.MapPost("/robots/{id:guid}/commands", CommandAsync).ForPcs()
            .RequireIdempotency<VacuumDbContext>()
            .Produces<VacuumCommandResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest);
    }

    /// <summary>What every route that waits for a PC has.</summary>
    private static RouteHandlerBuilder ForPcs(this RouteHandlerBuilder route) =>
        route.RequireAuthorization(VacuumAccess.Policy)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .ProducesProblem(StatusCodes.Status503ServiceUnavailable)
            .ProducesProblem(StatusCodes.Status504GatewayTimeout);

    private static async Task<IResult> BeginAsync(
        Guid id, VacuumCarrierRequest request, ICurrentUser current, VacuumCarriers carriers, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return VacuumEndpoints.Unauthenticated();
        }

        return string.IsNullOrWhiteSpace(request.AgentId)
            ? VacuumEndpoints.Invalid("agentId", "Informe o PC que vai guardar a chave.")
            : Answer(await carriers.BeginAsync(userId, id, request.AgentId, cancellationToken), TypedResults.Ok);
    }

    private static async Task<IResult> GiveAsync(
        Guid id, string agentId, VacuumKeyRequest request, ICurrentUser current, VacuumCarriers carriers, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return VacuumEndpoints.Unauthenticated();
        }

        if (request.TransferId is not { } transferId || transferId == Guid.Empty)
        {
            return VacuumEndpoints.Invalid("transferId", "Informe a entrega aberta no PC.");
        }

        return request.Sealed is { Length: >= 128 and <= 2048 } sealedKey && Base64().IsMatch(sealedKey)
            ? Answer(
                await carriers.GiveAsync(userId, id, agentId, transferId, sealedKey, cancellationToken), _ => TypedResults.NoContent())
            : VacuumEndpoints.Invalid("sealed", "Informe a chave selada pelo app.");
    }

    private static async Task<IResult> TakeAsync(
        Guid id, string agentId, ICurrentUser current, VacuumCarriers carriers, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return VacuumEndpoints.Unauthenticated();
        }

        return await carriers.TakeAsync(userId, id, agentId, cancellationToken) ? TypedResults.NoContent() : NotFound();
    }

    private static async Task<IResult> ReadAsync(Guid id, ICurrentUser current, VacuumCarriers carriers, CancellationToken cancellationToken) =>
        current.UserId is { } userId
            ? Answer(await carriers.ReadAsync(userId, id, cancellationToken), TypedResults.Ok)
            : VacuumEndpoints.Unauthenticated();

    private static async Task<IResult> CommandAsync(
        Guid id, VacuumCommandRequest request, ICurrentUser current, VacuumCarriers carriers, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return VacuumEndpoints.Unauthenticated();
        }

        if (request.Control is not { } control || !Word().IsMatch(control))
        {
            return VacuumEndpoints.Invalid("control", "Informe um dos controles do robô.");
        }

        return request.Value is not { } value
            || value.ValueKind is JsonValueKind.True or JsonValueKind.False
            || (value.ValueKind == JsonValueKind.String && Word().IsMatch(value.GetString()!))
                ? Answer(await carriers.CommandAsync(userId, id, control, request.Value, cancellationToken), TypedResults.Ok)
                : VacuumEndpoints.Invalid("value", "Informe uma das opções do controle, ou verdadeiro ou falso.");
    }

    private static IResult Answer<T>(VacuumResult<T> result, Func<T, IResult> done)
        where T : class =>
        result switch
        {
            { Value: { } value } => done(value),
            { Refusal: { } code } => Refused(code),
            _ => NotFound(),
        };

    private static IResult NotFound() =>
        Results.Problem(statusCode: StatusCodes.Status404NotFound, title: "Robô ou PC não encontrado.");

    /// <summary>A refusal of the PC or of the way to it. <c>code</c> is the one of the contract, unchanged; the sentence is always ours.</summary>
    private static IResult Refused(string code) => Results.Problem(
        statusCode: code switch
        {
            AgentErrors.OfflineCode or AgentErrors.StalledCode => StatusCodes.Status503ServiceUnavailable,
            AgentErrors.TimeoutCode => StatusCodes.Status504GatewayTimeout,
            _ => StatusCodes.Status409Conflict,
        },
        title: code switch
        {
            AgentErrors.OfflineCode => "O PC está desligado.",
            AgentErrors.StalledCode => "O PC está lento e não respondeu.",
            AgentErrors.TimeoutCode => "O PC não respondeu a tempo.",
            VacuumCodes.AgentOutdated => "Atualize o UniOver no PC.",
            VacuumCodes.AgentStarting => "O UniOver do PC está iniciando. Tente de novo em instantes.",
            AgentErrors.InvalidMessageCode => "O PC recusou a mensagem sem ler. Tente de novo em instantes.",
            VacuumCodes.Busy => "O PC já está atendendo outro pedido.",
            VacuumCodes.Expired => "Esta entrega da chave não vale mais. Comece de novo.",
            "no_screen" => "O PC não tem uma tela aberta para mostrar o código.",
            "sealed_invalid" => "O PC não conseguiu abrir a chave.",
            "unreachable" => "O robô não respondeu ao PC.",
            VacuumCodes.NotPaired => "A chave do robô mudou. Entregue de novo.",
            "not_known" => "Este modelo de robô não é controlado pelo PC.",
            "unknown_robot" => "O PC não tem a chave deste robô.",
            VacuumCodes.Invalid => "O PC não aceita este pedido.",
            _ => "O PC não conseguiu atender o pedido.",
        },
        type: ProblemDetailsExtensions.TypeBase + "vacuum-refused",
        extensions: new Dictionary<string, object?> { ["code"] = code });

    [GeneratedRegex(@"\A[A-Za-z0-9+/]+={0,2}\z", RegexOptions.CultureInvariant, matchTimeoutMilliseconds: 200)]
    private static partial Regex Base64();

    [GeneratedRegex(@"\A[A-Za-z0-9]{1,32}\z", RegexOptions.CultureInvariant, matchTimeoutMilliseconds: 200)]
    private static partial Regex Word();
}
