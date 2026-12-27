using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;

namespace UniOver.IntegrationTests.Identity.Households;

/// <summary>The migration of the shares changes what nobody can do: each kind of account answers the same before and after it.</summary>
[Collection(PostgresGroup.Name)]
public sealed class FamilyMigrationTests(PostgresFixture postgres)
{
    private const string Before = "20261227160000_AddClimateModulePermission";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed class EveryThing(string module) : IShareableThings
    {
        public string ModulePermission => module;

        public Task<IReadOnlyList<ShareableThing>> ListAsync(Guid holderId, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<ShareableThing>>([]);
    }

    [Fact]
    public async Task TheMigration_GivesNothingAndTakesNothing_FromAnyKindOfAccount()
    {
        var database = await postgres.CreateDatabaseAsync();
        await using (var context = IdentityApp.CreateContext(database.OwnerConnection))
        {
            await context.GetService<IMigrator>().MigrateAsync(Before, Ct);
        }

        var accounts = new Dictionary<string, (Guid Id, string Role)>();
        Dictionary<string, string> before;
        await using (var app = await PasskeyApp.StartAsync(postgres, new PasskeyAppOptions { Database = database }))
        {
            async Task<Guid> GuestAsync(string label, params string[] permissions) =>
                (await GuestSeed.CreateGuestAsync(app.Client, database, app.Time.GetUtcNow(), label, permissions)).UserId;

            await using var db = app.Db();
            accounts["owner"] = (await db.Users.Where(u => u.Role == AccountRoles.Owner).Select(u => u.Id).SingleAsync(Ct), AccountRoles.Owner);
            accounts["administrator"] = (await GuestAsync("Alice", Tv, AccessPermissions.PcModule), AccountRoles.Guest);
            accounts["member"] = (await GuestAsync("Bia", AccessPermissions.ShoppingModule), AccountRoles.Guest);
            accounts["invited"] = (await GuestAsync("Caio", Tv, AccessPermissions.TvControl), AccountRoles.Guest);

            // Written as the previous version writes them.
            var (administrator, member, household) = (accounts["administrator"].Id, accounts["member"].Id, Guid.NewGuid());
            await db.Database.ExecuteSqlAsync($"UPDATE identity.users SET people_manager_since = now() WHERE id = {administrator}", Ct);
            await db.Database.ExecuteSqlAsync(
                $"INSERT INTO identity.households (id, name, owner_user_id, created_at) VALUES ({household}, 'Casa', {administrator}, now())", Ct);
            await db.Database.ExecuteSqlAsync(
                $"INSERT INTO identity.household_members (household_id, user_id, joined_at) VALUES ({household}, {administrator}, now()), ({household}, {member}, now())", Ct);
            before = await AnswersAsync(app, accounts);
        }

        await using (var context = IdentityApp.CreateContext(database.OwnerConnection))
        {
            await context.Database.MigrateAsync(Ct);
        }

        // The modules offer their things here, so that the shares are really read.
        await using var migrated = await PasskeyApp.StartAsync(postgres, new PasskeyAppOptions
        {
            Database = database,
            ConfigureServices = services =>
            {
                foreach (var module in AccessPermissions.Modules.Append(ClimateAccess.Module))
                {
                    services.AddScoped<IShareableThings>(_ => new EveryThing(module));
                }
            },
        });

        (await AnswersAsync(migrated, accounts)).Should().Equal(before);
        before["owner"].Should().Contain(ClimateAccess.Module).And.Contain("people-managers");
        before["administrator"].Should().Contain("\"permissions\":[\"module:tv\",\"module:pc\"]").And.Contain("\"manages\":[\"people\"]");
        before["member"].Should().Contain("\"permissions\":[\"module:shopping\"]");
        before["invited"].Should().Contain("\"permissions\":[\"module:tv\",\"tv:control\"]");
        await using var after = migrated.Db();
        (await after.HouseholdMembers.AsNoTracking().ToListAsync(Ct)).Should().HaveCount(2)
            .And.OnlyContain(m => m.Kind == HouseholdKinds.Family && m.Until == null && m.Length == null && m.PausedAt == null);
        (await after.HouseholdShares.AnyAsync(Ct)).Should().BeFalse();
    }

    private const string Tv = AccessPermissions.TvModule;

    /// <summary>The whole answer of <c>GET /me</c> and each permission of the catalog, as the routes check it.</summary>
    private static async Task<Dictionary<string, string>> AnswersAsync(PasskeyApp app, Dictionary<string, (Guid Id, string Role)> accounts)
    {
        var grants = app.Services.GetRequiredService<IAccessGrants>();
        var answers = new Dictionary<string, string>();
        foreach (var (name, (id, role)) in accounts)
        {
            var now = app.Time.GetUtcNow();
            var token = IdentityApp.CraftToken(app.SigningKey, now.AddMinutes(-1), now.AddMinutes(5), subject: id, role: role);
            using var response = await app.SendAsync(HttpMethod.Get, "/api/v1/identity/me", null, token);
            response.EnsureSuccessStatusCode();
            var held = new List<string>();
            foreach (var permission in PermissionCatalog.All)
            {
                held.Add($"{permission}={await grants.HasAsync(id, permission, Ct)}/{await grants.HasOwnAsync(id, permission, Ct)}");
            }

            answers[name] = JsonSerializer.Serialize(await PasskeyApp.JsonAsync(response)) + string.Join(',', held);
        }

        return answers;
    }
}
