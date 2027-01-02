using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Training;
using UniOver.IntegrationTests.Tv;
using UniOver.Modules.Identity.Domain;

namespace UniOver.IntegrationTests.Identity.People;

/// <summary>Shortcuts of the tests of people management: the real Host with every module migrated and a fake clock.</summary>
internal static class PeopleKit
{
    public const string GuestsRoute = "/api/v1/identity/guests";
    public const string Invites = "/api/v1/identity/guest-invites";
    public const string MyUsage = "/api/v1/identity/me/usage";
    public const string TvRoute = "/api/v1/tv/shortcuts";
    public const string PcRoute = "/api/v1/pc/status";
    public const string ManagerAction = "identity.people-manager-change";
    public const string ProblemBase = ProblemDetailsExtensions.TypeBase;

    /// <summary>A Wednesday, 15:00 in the default time zone of the accounts (UTC-3).</summary>
    public static readonly DateTimeOffset Wednesday = new(2026, 12, 16, 18, 0, 0, TimeSpan.Zero);

    public static CancellationToken Ct => TestContext.Current.CancellationToken;

    public static async Task<IdentityApp> StartAsync(PostgresFixture postgres, IReadOnlyDictionary<string, string?>? extra = null)
    {
        var database = await postgres.CreateMigratedDatabaseAsync(
            IdentityApp.CreateContext, DevicesApp.CreateContext, TvApp.CreateContext, TrainingApp.CreateContext, TrainingApp.CreateShoppingContext, TrainingApp.CreateVacuumContext);
        return await IdentityApp.StartAsync(postgres, new IdentityAppOptions { Database = database, Start = Wednesday, Extra = extra });
    }

    public static Task<GuestSession> GuestAsync(IdentityApp app, string label, params string[] permissions) =>
        GuestSeed.CreateGuestAsync(
            app.Client, app.Database, app.Time.GetUtcNow(), label, permissions.Length == 0 ? AccessPermissions.Grantable : permissions);

    /// <summary>Records the confirmation the passkey flow would have recorded for this session.</summary>
    public static async Task ConfirmAsync(IdentityApp app, LoggedIn login, string action)
    {
        var token = new JsonWebToken(login.AccessToken);
        await using var db = app.Db();
        db.StepUpConfirmations.Add(StepUpConfirmation.Create(
            Guid.Parse(token.Subject), Guid.Parse(token.GetClaim(UniOverAuth.SessionClaim).Value), action, app.Time.GetUtcNow(), TimeSpan.FromMinutes(5)));
        await db.SaveChangesAsync(Ct);
    }

    public static async Task<GuestSession> ManagerAsync(IdentityApp app, LoggedIn owner, string label, params string[] permissions)
    {
        var guest = await GuestAsync(app, label, permissions);
        await ConfirmAsync(app, owner, ManagerAction);
        using var response = await app.SendAsync(HttpMethod.Post, $"{GuestsRoute}/{guest.UserId}/people-manager", bearer: owner.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.NoContent, await response.Content.ReadAsStringAsync(Ct));
        return guest;
    }

    public static async Task<JsonElement> JsonAsync(IdentityApp app, string route, LoggedIn login)
    {
        using var response = await app.GetAsync(route, login.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(Ct));
        return await IdentityApp.JsonAsync(response);
    }

    public static async Task ProblemAsync(HttpResponseMessage response, HttpStatusCode status, string type)
    {
        var body = await response.Content.ReadAsStringAsync(Ct);
        response.StatusCode.Should().Be(status, body);
        JsonDocument.Parse(body).RootElement.GetProperty("type").GetString().Should().Be(ProblemBase + type);
    }

    public static async Task<List<LoginAuditEntry>> AuditAsync(IdentityApp app, string name)
    {
        await using var db = app.Db();
        return await db.LoginAudit.AsNoTracking().Where(a => a.Event == name).OrderBy(a => a.OccurredAt).ToListAsync(Ct);
    }
}
