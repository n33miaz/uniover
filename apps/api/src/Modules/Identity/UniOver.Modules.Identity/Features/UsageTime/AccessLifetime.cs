using Microsoft.Extensions.Options;
using UniOver.SharedKernel.Usage;

namespace UniOver.Modules.Identity.Features.UsageTime;

internal sealed class AccessLifetime(IOptions<IdentityModuleOptions> options) : IAccessLifetime
{
    public TimeSpan Longest => options.Value.AccessLifetime;
}
