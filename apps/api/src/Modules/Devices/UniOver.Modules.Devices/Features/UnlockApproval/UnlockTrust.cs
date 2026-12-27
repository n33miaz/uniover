using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Persistence;

namespace UniOver.Modules.Devices.Features.UnlockApproval;

/// <summary>O que o PC precisa fixar para aceitar a aprovação, e o código que a pessoa digita nele para conferir.</summary>
internal sealed record UnlockTrustResponse(string Device, IReadOnlyList<string> Keys, string Code);

/// <summary>Os mesmos valores, sem o código: para o agente eles são só candidatos, e o código vem da pessoa.</summary>
internal sealed record UnlockCandidatesResponse(string Device, IReadOnlyList<string> Keys);

/// <summary>
/// O código de confiança da trava (ADR 0042): amarra o identificador do PC e as chaves públicas num texto que se lê no app e
/// se digita no PC. A janela do instalador calcula o mesmo valor; os dois lados são testados contra
/// <c>contracts/agent/secure-desktop/vectors/unlock-trust.v1.json</c>.
/// </summary>
internal static class UnlockTrust
{
    private const string Domain = "uniover-unlock-trust-v1";
    private const string Crockford = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    private const int CodeBytes = 10;
    private const int KeyBytes = 32;
    private const int GroupLength = 4;

    /// <summary>
    /// Os primeiros 80 bits do SHA-256 do domínio, do PC e das chaves, separados por <c>\n</c>, em quatro grupos de base32 de
    /// Crockford. A ordem e a repetição das chaves não mudam o código.
    /// </summary>
    public static string Code(string device, IEnumerable<string> keys)
    {
        ArgumentNullException.ThrowIfNull(keys);
        var ordered = Order(keys);

        // Fora do formato, um valor poderia conter o separador e dois conjuntos diferentes dariam o mesmo código.
        if (!AgentSlug.IsValid(device))
        {
            throw new ArgumentException("Identificador do PC fora do formato.", nameof(device));
        }

        if (ordered.Count == 0 || !ordered.All(IsKey))
        {
            throw new ArgumentException("Chave pública fora do formato.", nameof(keys));
        }

        var hash = SHA256.HashData(Encoding.ASCII.GetBytes(string.Join('\n', [Domain, device, .. ordered])));
        var code = new StringBuilder();
        for (int bit = 0; bit < CodeBytes * 8; bit += 5)
        {
            if (bit > 0 && bit % (GroupLength * 5) == 0)
            {
                code.Append('-');
            }

            // Cinco bits podem atravessar dois bytes; o hash tem mais bytes que o código, então o segundo sempre existe.
            var pair = (hash[bit / 8] << 8) | hash[(bit / 8) + 1];
            code.Append(Crockford[(pair >> (11 - (bit % 8))) & 31]);
        }

        return code.ToString();
    }

    /// <summary>As chaves sem repetição, em ordem ordinal: a única em que duas linguagens concordam.</summary>
    public static IReadOnlyList<string> Order(IEnumerable<string> keys) =>
        [.. keys.Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal)];

    // Base64 tem mais de uma escrita para os mesmos bytes: só vale a canônica.
    private static bool IsKey(string key)
    {
        Span<byte> bytes = stackalloc byte[KeyBytes];
        return Convert.TryFromBase64String(key, bytes, out var written)
            && written == KeyBytes
            && string.Equals(Convert.ToBase64String(bytes), key, StringComparison.Ordinal);
    }
}

internal static class UnlockTrustEndpoints
{
    /// <summary>
    /// As duas rotas dos valores que o PC fixa. Como a aprovação, só existem com a opção ligada e uma chave válida.
    /// </summary>
    public static void MapUnlockTrust(this IEndpointRouteBuilder group, UnlockSigningKeys keys)
    {
        if (!keys.Available)
        {
            return;
        }

        group.MapGet("/agents/{id:guid}/unlock-trust", ForOwnerAsync)
            .RequireAuthorization(UnlockApprovalEndpoint.Policy)
            // Não divide o limite da aprovação: ler o código não pode fazer uma tentativa parar antes da linha de auditoria.
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces<UnlockTrustResponse>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

        group.MapGet("/agents/{agentId}/unlock-candidates", ForAgent)
            .RequireAuthorization(DeviceAuth.AgentPolicy)
            .RequireRateLimiting(RateLimitPolicies.AgentToken)
            .Produces<UnlockCandidatesResponse>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
    }

    /// <summary>
    /// Só a conta que pareou o PC, administradora ou convidada, recebe o código. Quem o esconde de uma conta sem passkey é o
    /// app: ele não é segredo nem autoriza nada, e a passkey é exigida em cada aprovação (<see cref="UnlockApprovalHandler"/>).
    /// </summary>
    private static async Task<IResult> ForOwnerAsync(
        Guid id, ICurrentUser current, HttpContext http, DevicesDbContext db, IAccessGrants grants, UnlockSigningKeys keys,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        // Antes de procurar o PC: esta recusa é igual para um PC que existe e para um que não existe.
        if (!await grants.HasOwnAsync(userId, AccessPermissions.PcModule, cancellationToken))
        {
            return await PcProblems.RefusedByTimeAsync(grants, userId, cancellationToken)
                ?? TypedResults.StatusCode(StatusCodes.Status403Forbidden);
        }

        var device = await db.Agents.AsNoTracking()
            .Where(a => a.Id == id && a.RevokedAt == null && a.PairedBy == userId)
            .Select(a => a.Slug)
            .SingleOrDefaultAsync(cancellationToken);
        if (device is null)
        {
            return TypedResults.NotFound();
        }

        http.Response.Headers.CacheControl = "no-store";
        return TypedResults.Ok(new UnlockTrustResponse(device, keys.PublicKeys, UnlockTrust.Code(device, keys.PublicKeys)));
    }

    // agentId só está aqui para o contrato o declarar: a política já o conferiu com o token, que também recusa o PC revogado.
    private static Ok<UnlockCandidatesResponse> ForAgent(string agentId, HttpContext http, UnlockSigningKeys keys)
    {
        _ = agentId;
        http.Response.Headers.CacheControl = "no-store";
        return TypedResults.Ok(new UnlockCandidatesResponse(
            http.User.FindFirstValue(DeviceAuth.SlugClaim) ?? string.Empty, keys.PublicKeys));
    }
}
