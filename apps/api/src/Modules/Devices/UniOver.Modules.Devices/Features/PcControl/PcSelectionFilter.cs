using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.OpenApi;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcSharing;
using UniOver.Modules.Devices.Features.RemoteCare;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>
/// O único lugar que lê e confere o <c>pcId</c>, para uma rota nova não conseguir, por esquecimento, ignorá-lo e agir no outro PC. Só passa
/// um PC que a própria pessoa pareou, ou que foi compartilhado com ela, e que não foi revogado; o de outra conta, o desconhecido, o revogado,
/// o malformado e o parâmetro repetido
/// respondem o mesmo 404, e nada chega a agente nenhum. Se o PC está fora do ar ou com o controle desligado, quem responde é a rota, como já
/// respondia para o único PC da pessoa: nunca há reserva no outro. No PC compartilhado, a rota fora dos escopos da pessoa, ou que não disse
/// o que pede de quem o recebeu, responde 403 aqui, antes de ler o corpo do pedido.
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
                Description = "O PC da própria conta, ou compartilhado com ela, que atende o pedido (o agentId do estado). Sem ele, um PC da própria conta, e o conectado primeiro: o do canal aberto por este login, depois o da mesma rede, depois o mais antigo. Só quem não tem nenhum usa assim um compartilhado.",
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
        var isNamed = http.Request.Query.TryGetValue(Parameter, out var raw);

        // Quase todo compartilhamento tem o controle: sem PC nomeado, a rota que só pede isso segue direto (nem a do uso do canal lê o banco),
        // e quem recebeu da família um PC sem ele é recusado quando a rota o escolhe.
        if (!isNamed && PcMemberRoutes.ScopeOf(http) == PcMemberScopes.Control)
        {
            return await next(context);
        }

        var services = http.RequestServices;
        if (services.GetRequiredService<ICurrentUser>().UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        var resolver = services.GetRequiredService<PcAgentResolver>();
        if (!isNamed)
        {
            return await resolver.IsRefusedAsync(userId, http.RequestAborted) ? PcProblems.NotShared() : await next(context);
        }

        if (raw.Count != 1
            || !Guid.TryParseExact(raw[0], "D", out var agentId)
            || await resolver.ReachAsync(userId, agentId, http.RequestAborted) is not { } pc
            || NamesAChannelOfAnotherPc(http, userId, agentId))
        {
            return Results.NotFound();
        }

        if (pc.Shared is { } held && !PcMemberRoutes.Serves(http, held))
        {
            return PcProblems.NotShared();
        }

        resolver.UseOnly(agentId);
        return await next(context);
    }

    /// <summary>As rotas de um canal já aberto valem para o PC em que ele abriu: nomear outro não mexe nele.</summary>
    private static bool NamesAChannelOfAnotherPc(HttpContext http, Guid userId, Guid agentId) =>
        Guid.TryParse(http.GetRouteValue("sessionId") as string, out var sessionId)
        && http.RequestServices.GetRequiredService<PcRtcSessions>().IsOnAnotherPc(sessionId, userId, agentId);
}
