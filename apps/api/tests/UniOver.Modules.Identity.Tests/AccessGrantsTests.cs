using System.Security.Claims;
using AwesomeAssertions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Web;

namespace UniOver.Modules.Identity.Tests;

public class AccessGrantsTests
{
    private static readonly Guid UserId = Guid.Parse("3f0c2a52-7d1e-4f0b-9a43-1d9c6b1f4a10");

    private static readonly PermissionRequirement PairPc = new(AccessPermissions.TvModule, [AccessPermissions.PcModule]);

    [Theory]
    [InlineData(AccessPermissions.TvModule, 1)]
    [InlineData(AccessPermissions.PcModule, 2)]
    public async Task Guest_IsAllowedByThePrimaryPermissionOrAnAlternative(string granted, int lookups)
    {
        var grants = new FixedGrants(granted);

        (await AllowsAsync(Guest(), PairPc, grants)).Should().BeTrue();

        grants.Asked.Should().HaveCount(lookups).And.OnlyContain(asked => asked.UserId == UserId);
    }

    [Fact]
    public async Task Guest_IsRefused_WhenNeitherThePrimaryNorAnAlternativeIsGranted()
    {
        var grants = new FixedGrants(AccessPermissions.ShoppingModule);

        (await AllowsAsync(Guest(), PairPc, grants)).Should().BeFalse();

        grants.Asked.Select(asked => asked.Permission).Should().Equal(AccessPermissions.TvModule, AccessPermissions.PcModule);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("not-a-guid")]
    [InlineData("3f0c2a52-7d1e-4f0b-9a43")]
    public async Task Guest_WithAMissingOrMalformedSubject_IsRefused_WithoutALookup(string? subject)
    {
        var grants = new FixedGrants([.. AccessPermissions.All]);

        (await AllowsAsync(Principal(AccountRoles.Guest, subject), PairPc, grants)).Should().BeFalse();

        grants.Asked.Should().BeEmpty();
    }

    [Fact]
    public async Task Guest_IsRefused_WhenNothingImplementsTheGrants()
    {
        (await AllowsAsync(Guest(), PairPc, grants: null)).Should().BeFalse();
    }

    [Fact]
    public async Task UnauthenticatedCaller_IsRefused_EvenWithOwnerClaims()
    {
        var caller = new ClaimsPrincipal(new ClaimsIdentity([new Claim(UniOverAuth.RoleClaim, AccountRoles.Owner)]));

        (await AllowsAsync(caller, PairPc, new FixedGrants([.. AccessPermissions.All]))).Should().BeFalse();
    }

    [Fact]
    public async Task Owner_IsAllowed_WithoutALookup()
    {
        var grants = new FixedGrants();

        (await AllowsAsync(Principal(AccountRoles.Owner, subject: null), PairPc, grants)).Should().BeTrue();

        grants.Asked.Should().BeEmpty();
    }

    [Theory]
    [InlineData("unknown:permission", AccessPermissions.PcModule)]
    [InlineData(AccessPermissions.TvModule, "unknown:permission")]
    public async Task Owner_IsRefused_ARequirementOutsideTheCatalog(string permission, string alternative)
    {
        var requirement = new PermissionRequirement(permission, [alternative]);

        (await AllowsAsync(Principal(AccountRoles.Owner, subject: null), requirement, new FixedGrants())).Should().BeFalse();
    }

    [Fact]
    public void RequireAnyPermission_KeepsThePrimaryAndTheAlternatives()
    {
        var policy = new AuthorizationPolicyBuilder().RequireAnyPermission(AccessPermissions.TvModule, AccessPermissions.PcModule).Build();

        var requirement = policy.Requirements.OfType<PermissionRequirement>().Single();
        requirement.Permission.Should().Be(AccessPermissions.TvModule);
        requirement.Alternatives.Should().Equal(AccessPermissions.PcModule);
    }

    [Theory]
    [InlineData("unknown:permission", AccessPermissions.PcModule)]
    [InlineData(AccessPermissions.TvModule, "unknown:permission")]
    [InlineData(AccessPermissions.TvModule, "MODULE:PC")]
    [InlineData(AccessPermissions.TvModule, "")]
    [InlineData(AccessPermissions.TvModule, null)]
    public void RequireAnyPermission_RefusesAPermissionOutsideTheCatalog(string permission, string? alternative)
    {
        var act = () => new AuthorizationPolicyBuilder().RequireAnyPermission(permission, alternative!);

        act.Should().Throw<ArgumentException>();
    }

    private static ClaimsPrincipal Guest() => Principal(AccountRoles.Guest, UserId.ToString());

    private static ClaimsPrincipal Principal(string role, string? subject)
    {
        List<Claim> claims = [new(UniOverAuth.RoleClaim, role)];
        if (subject is not null)
        {
            claims.Add(new Claim(UniOverAuth.SubjectClaim, subject));
        }

        return new ClaimsPrincipal(new ClaimsIdentity(claims, "test"));
    }

    private static async Task<bool> AllowsAsync(ClaimsPrincipal user, PermissionRequirement requirement, IAccessGrants? grants)
    {
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddUniOverAuthentication(new ConfigurationBuilder().Build());
        if (grants is not null)
        {
            services.AddSingleton(grants);
        }

        await using var provider = services.BuildServiceProvider();
        await using var scope = provider.CreateAsyncScope();
        var authorization = scope.ServiceProvider.GetRequiredService<IAuthorizationService>();

        return (await authorization.AuthorizeAsync(user, resource: null, requirement)).Succeeded;
    }

    private sealed class FixedGrants(params string[] granted) : IAccessGrants
    {
        public List<(Guid UserId, string Permission)> Asked { get; } = [];

        public Task<bool> HasAsync(Guid userId, string permission, CancellationToken cancellationToken = default)
        {
            Asked.Add((userId, permission));
            return Task.FromResult(granted.Contains(permission, StringComparer.Ordinal));
        }

        public Task<IReadOnlyList<string>> GetAsync(Guid userId, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<string>>(granted);
    }
}
