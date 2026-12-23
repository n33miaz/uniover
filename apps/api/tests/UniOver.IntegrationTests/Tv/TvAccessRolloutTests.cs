using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using UniOver.BuildingBlocks.Messaging;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// The handover between the version that still follows the default TV and the one that ends it (ADR 0043, step d): whatever is
/// on the way during the last conversion, the final TV list is what the invite and the sharing say.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvAccessRolloutTests(PostgresFixture postgres)
{
    private static readonly string[] TvOnly = ["module:tv", "tv:control"];

    private static readonly string[] TrainingOnly = ["module:training"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<Guid> DefaultTvAsync(TvApp app)
    {
        await using var db = app.Db();
        return await db.Tvs.Where(t => t.IsDefault).Select(t => t.Id).SingleAsync(Ct);
    }

    /// <summary>A second TV of the administrator, who invites.</summary>
    private static async Task<Guid> AddTvAsync(TvApp app)
    {
        var pc = await app.PairAsync("PC do Quarto");
        await using var devices = DevicesApp.CreateContext(app.Database.OwnerConnection);
        var administrator = await devices.Agents.Where(a => a.Slug == TvApp.AgentSlug).Select(a => a.PairedBy).SingleAsync(Ct);
        await devices.Agents.Where(a => a.Slug == pc.Slug).ExecuteUpdateAsync(set => set.SetProperty(a => a.PairedBy, administrator), Ct);
        await using var db = app.Db();
        var tv = ConfiguredTv.Create(null, pc.Slug, false, administrator, app.Time.GetUtcNow());
        db.Tvs.Add(tv);
        await db.SaveChangesAsync(Ct);
        return tv.Id;
    }

    /// <summary>Invites through the API and accepts. Does not wait for the delivery.</summary>
    private static async Task<string> AcceptInviteAsync(TvApp app, VirtualAuthenticator passkey, Guid tvId, Func<Task>? beforeAccepting = null)
    {
        await app.ConfirmOwnerActionAsync(passkey, "identity.guest-invite");
        using var invited = await app.SendAsync(
            HttpMethod.Post, "/api/v1/identity/guest-invites", new { displayName = "Alice", permissions = TvOnly, tvIds = new[] { tvId } });
        invited.StatusCode.Should().Be(HttpStatusCode.OK);
        var token = (await TvApp.JsonAsync(invited)).GetProperty("token").GetString();
        if (beforeAccepting is not null)
        {
            await beforeAccepting();
        }

        using var accepted = await GuestSeed.AcceptAsync(app.Client, token, GuestSeed.NewEmail(), GuestSeed.NewPassword());
        return (await GuestSeed.ReadLoginAsync(accepted)).AccessToken;
    }

    private static async Task<List<Guid>> ListedTvsAsync(TvApp app, string bearer)
    {
        using var response = await app.GetAsync("/api/v1/tv/tvs", bearer: bearer);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return [.. (await TvApp.JsonAsync(response)).GetProperty("items").EnumerateArray().Select(item => item.GetProperty("id").GetGuid())];
    }

    [Fact]
    public async Task InviteAcceptedBeforeTheConversion_AndDeliveredByThePreviousVersionAfterIt_SharesOnlyTheChosenTv()
    {
        var handover = new Handover();
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions
        {
            ConfigureServices = services =>
            {
                services.AddSingleton(handover);
                services.RemoveAll<IIntegrationEventHandler<GuestInviteTvsShared>>();
                services.AddScoped<IIntegrationEventHandler<GuestInviteTvsShared>, PreviousVersionDelivery>();
            },
        });
        using var passkey = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(passkey);
        var chosen = await AddTvAsync(app);
        List<Guid> whilePending;
        string guest;
        try
        {
            guest = await AcceptInviteAsync(app, passkey, chosen);
            await handover.Reached.Task.WaitAsync(TimeSpan.FromSeconds(15), Ct);

            await app.ConvertImplicitAccessAsync();
            whilePending = await ListedTvsAsync(app, guest);
        }
        finally
        {
            handover.Release.TrySetResult();
        }

        await GuestSeed.WaitForIdentityOutboxAsync(app.Database);

        (await ListedTvsAsync(app, guest)).Should().Equal([chosen], "the invite shares this TV and no other");
        whilePending.Should().BeEmpty("nothing was shared yet, and the default TV is not in the invite");
    }

    [Fact]
    public async Task InviteDeliveredBeforeTheConversion_WhenItsTvHadLeft_DoesNotGiveTheDefaultTv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var passkey = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(passkey);
        var chosen = await AddTvAsync(app);
        var guest = await AcceptInviteAsync(
            app, passkey, chosen, () => app.ExecuteSqlAsync($"DELETE FROM tv.tvs WHERE id = '{chosen}'"));
        await GuestSeed.WaitForIdentityOutboxAsync(app.Database);

        await app.ConvertImplicitAccessAsync();

        (await ListedTvsAsync(app, guest)).Should().BeEmpty();
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task TvModuleGrantedDuringTheHandover_GivesTheDefaultTvOnlyBeforeTheConversion_AndSharingAlwaysWorks(bool beforeConversion)
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var passkey = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(passkey);
        var defaultTv = await DefaultTvAsync(app);
        var guest = await app.NewGuestAsync("Alice", TrainingOnly, 41);

        if (beforeConversion)
        {
            await GrantTvAsync();
            await app.ConvertImplicitAccessAsync();
        }
        else
        {
            await app.ConvertImplicitAccessAsync();
            await GrantTvAsync();
        }

        (await ListedTvsAsync(app, guest.Login.AccessToken)).Should().Equal(beforeConversion ? [defaultTv] : []);

        await app.ConfirmOwnerActionAsync(passkey, "tv.bind-agent");
        using var share = await app.SendAsync(HttpMethod.Put, $"/api/v1/tv/tvs/{defaultTv}/members", new { userIds = new[] { guest.UserId } });
        share.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ListedTvsAsync(app, guest.Login.AccessToken)).Should().Equal(defaultTv);

        async Task GrantTvAsync()
        {
            await app.ConfirmOwnerActionAsync(passkey, "identity.permissions-change");
            using var put = await app.SendAsync(
                HttpMethod.Put, $"/api/v1/identity/guests/{guest.UserId}/permissions", new { permissions = TrainingOnly.Concat(TvOnly) });
            put.StatusCode.Should().Be(HttpStatusCode.OK);
            await GuestSeed.WaitForIdentityOutboxAsync(app.Database);
        }
    }

    private sealed class Handover
    {
        public TaskCompletionSource Reached { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    }

    /// <summary>
    /// The delivery of the version before the conversion, for a TV that still belongs to who invited: it only adds the chosen
    /// TVs and knows nothing of converted memberships. Held until the conversion of the new version has finished.
    /// </summary>
    private sealed class PreviousVersionDelivery(TvDbContext db, TimeProvider time, Handover handover) : IIntegrationEventHandler<GuestInviteTvsShared>
    {
        public async Task HandleAsync(GuestInviteTvsShared integrationEvent, CancellationToken cancellationToken)
        {
            handover.Reached.TrySetResult();
            await handover.Release.Task.WaitAsync(cancellationToken);
            db.TvMembers.AddRange(integrationEvent.TvIds.Select(tvId => TvMember.Create(tvId, integrationEvent.UserId, time.GetUtcNow())));
            await db.SaveChangesAsync(cancellationToken);
        }
    }
}
