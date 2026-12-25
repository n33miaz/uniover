using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.OpenApi;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Features.RemoteCare;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>
/// O único lugar que lê e confere o <c>pcId</c>, para uma rota nova não conseguir, por esquecimento, ignorá-lo e agir no outro PC. Só passa
/// um PC que a própria pessoa pareou e que não foi revogado; o de outra conta, o desconhecido, o revogado, o malformado e o parâmetro repetido
/// respondem o mesmo 404, e nada chega a agente nenhum. Se o PC está fora do ar ou com o controle desligado, quem responde é a rota, como já
/// respondia para o único PC da pessoa: nunca há reserva no outro.
/// </summary>
internal static class PcSelectionFilter
{
    public const string Parameter = "pcId";

    /// <summary>Liga a escolha do PC a todas as rotas do grupo e a declara no contrato.</summary>
    public static RouteGroupBuilder WithPcSelection(this RouteGroupBuilder group)
    {
        ArgumentNullException.ThrowIfNull(group);

        group.AddEndpointFilter(InvokeAsync);
        group.ProducesProblem(StatusCodes.Status404NotFound);
        group.AddOpenApiOperationTransformer((operation, _, _) =>
        {
            operation.Parameters ??= [];
            operation.Parameters.Add(new OpenApiParameter
            {
                Name = Parameter,
                In = ParameterLocation.Query,
                Required = false,
                Description = "O PC da própria conta que atende o pedido (o agentId do estado). Sem ele, um PC conectado: o do canal aberto por este login, depois o da mesma rede, depois o mais antigo.",
                Schema = new OpenApiSchema { Type = JsonSchemaType.String, Format = "uuid" },
            });
            return Task.CompletedTask;
        });
        return group;
    }

    public static async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(next);

        var http = context.HttpContext;
        if (!http.Request.Query.TryGetValue(Parameter, out var raw))
        {
            return await next(context);
        }

        var services = http.RequestServices;
        if (services.GetRequiredService<ICurrentUser>().UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        var resolver = services.GetRequiredService<PcAgentResolver>();
        if (raw.Count != 1
            || !Guid.TryParseExact(raw[0], "D", out var agentId)
            || !await resolver.OwnsAsync(userId, agentId, http.RequestAborted)
            || NamesAChannelOfAnotherPc(http, userId, agentId))
        {
            return Results.NotFound();
        }

        resolver.UseOnly(agentId);
        return await next(context);
    }

    /// <summary>As rotas de um canal já aberto valem para o PC em que ele abriu: nomear outro não mexe nele.</summary>
    private static bool NamesAChannelOfAnotherPc(HttpContext http, Guid userId, Guid agentId) =>
        Guid.TryParse(http.GetRouteValue("sessionId") as string, out var sessionId)
        && http.RequestServices.GetRequiredService<PcRtcSessions>().IsOnAnotherPc(sessionId, userId, agentId);
}
