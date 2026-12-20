using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;

namespace UniOver.Modules.Identity.Security;

/// <summary>
/// Adds the session check to both JWT schemes (API access token and stream ticket): a token whose login session ended
/// (logout, device revoked, password changed, refresh reuse) is refused with 401 on the next request, on every module.
/// Tokens without a <c>sid</c> claim are left as they were: the server never issues one, and they carry no session to check.
/// </summary>
internal sealed class SessionCheck : IPostConfigureOptions<JwtBearerOptions>
{
    public void PostConfigure(string? name, JwtBearerOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        if (name is not (JwtBearerDefaults.AuthenticationScheme or UniOverAuth.StreamScheme))
        {
            return;
        }

        options.Events ??= new JwtBearerEvents();
        var previous = options.Events.OnTokenValidated;
        options.Events.OnTokenValidated = async context =>
        {
            await previous(context);
            if (context.Result is not null || context.Principal is not { } principal)
            {
                return;
            }

            var session = principal.FindFirst(UniOverAuth.SessionClaim)?.Value;
            if (session is null)
            {
                return;
            }

            if (!Guid.TryParse(session, out var sessionId)
                || !Guid.TryParse(principal.FindFirst(UniOverAuth.SubjectClaim)?.Value, out var userId))
            {
                context.Fail("Invalid session claims.");
                return;
            }

            var status = context.HttpContext.RequestServices.GetRequiredService<SessionStatus>();
            if (await status.HasEndedAsync(userId, sessionId, context.HttpContext.RequestAborted))
            {
                context.Fail("The session of this token ended.");
            }
        };
    }
}
