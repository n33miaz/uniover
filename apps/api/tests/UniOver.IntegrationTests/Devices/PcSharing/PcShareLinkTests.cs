using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Devices.UnlockApproval;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Devices.PcSharing;

/// <summary>The account that paired a PC gives it to another account by a single-use link (ADR 0050).</summary>
[Collection(PostgresGroup.Name)]
public sealed class PcShareLinkTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task WhoAcceptsTheLink_SeesThePcAsShared_AndControlsIt()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno");
        (await app.StatusAsync(bruno.Login.AccessToken)).GetProperty("available").GetBoolean().Should().BeFalse();

        var (id, secret) = await app.CreateLinkAsync(alice, "screen");
        secret.Should().HaveLength(43);
        var listed = (await app.ItemsAsync(alice.Bearer, alice.Pc.Id, "share-links")).Should().ContainSingle().Subject;
        listed.GetProperty("id").GetGuid().Should().Be(id);
        listed.Texts("scopes").Should().Equal("control", "screen");
        listed.GetRawText().Should().NotContain(secret);

        using (var accepted = await app.AcceptAsync(bruno.Login.AccessToken, secret))
        {
            accepted.StatusCode.Should().Be(HttpStatusCode.OK);
            var body = await DevicesApp.JsonAsync(accepted);
            body.GetProperty("pcId").GetGuid().Should().Be(alice.Pc.Id);
            body.GetProperty("name").GetString().Should().Be("PC de Alice");
            body.Texts("scopes").Should().Equal("control", "screen");
        }

        var shared = (await app.StatusAsync(bruno.Login.AccessToken)).GetProperty("pcs").EnumerateArray().Should().ContainSingle().Subject;
        shared.GetProperty("agentId").GetGuid().Should().Be(alice.Pc.Id);
        shared.GetProperty("shared").GetBoolean().Should().BeTrue();
        shared.GetProperty("ownerName").GetString().Should().Be(await NameAsync(app, alice.Session.UserId));
        shared.Texts("scopes").Should().Equal("control", "screen");
        var own = (await app.StatusAsync(alice.Bearer)).GetProperty("pcs").EnumerateArray().Should().ContainSingle().Subject;
        own.GetProperty("shared").GetBoolean().Should().BeFalse();
        own.GetProperty("ownerName").ValueKind.Should().Be(JsonValueKind.Null);
        own.Texts("scopes").Should().Equal("control", "screen", "power");

        var (command, status, _) = await app.RunAsync(alice.Agent, "key", new { key = "ENTER" }, bruno.Login.AccessToken);
        status.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("target").GetString().Should().Be($"agent:{alice.Pc.Slug}");
    }

    [Fact]
    public async Task ALinkThatCannotBeAccepted_AnswersAsAnUnknownOne()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno");
        var carla = await app.PersonAsync("Carla");
        using var unknown = await app.AcceptAsync(carla.Login.AccessToken, new string('A', 43));
        unknown.StatusCode.Should().Be(HttpStatusCode.Gone);

        var (_, used) = await app.CreateLinkAsync(alice);
        using (var accepted = await app.AcceptAsync(bruno.Login.AccessToken, used))
        {
            accepted.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await ShouldBeAsUnknownAsync(carla.Login.AccessToken, used, "used");
        await ShouldBeAsUnknownAsync(bruno.Login.AccessToken, used, "used by the same account");

        var (expiredId, expired) = await app.CreateLinkAsync(alice);
        await using (var db = app.App.Db())
        {
            await db.PcShareLinks.Where(l => l.Id == expiredId)
                .ExecuteUpdateAsync(set => set.SetProperty(l => l.ExpiresAt, app.App.Time.GetUtcNow()), Ct);
        }

        await ShouldBeAsUnknownAsync(carla.Login.AccessToken, expired, "expired");

        var (revokedId, revoked) = await app.CreateLinkAsync(alice);
        using (var revoke = await app.SendAsync(
            HttpMethod.Delete, PcSharingApp.PcUrl(alice.Pc.Id, $"share-links/{revokedId}"), alice.Bearer))
        {
            revoke.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        await ShouldBeAsUnknownAsync(carla.Login.AccessToken, revoked, "revoked");
        var (_, open) = await app.CreateLinkAsync(alice);
        await ShouldBeAsUnknownAsync(alice.Bearer, open, "the own link");
        await ShouldBeAsUnknownAsync(carla.Login.AccessToken, "not a secret", "malformed");
        await ShouldBeAsUnknownAsync(carla.Login.AccessToken, null, "missing");
        using (var removed = await app.App.RevokeRawAsync(app.Login, alice.Pc.Id))
        {
            removed.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await ShouldBeAsUnknownAsync(carla.Login.AccessToken, open, "the PC was removed");

        async Task ShouldBeAsUnknownAsync(string bearer, string? secret, string why)
        {
            using var actual = await app.AcceptAsync(bearer, secret);
            (await UnlockTrustTests.ShapeAsync(actual)).Should().Be(await UnlockTrustTests.ShapeAsync(unknown), why);
        }
    }

    [Theory]
    [InlineData("revoke")]
    [InlineData("pause")]
    public async Task ALinkOfARemovedOrPausedAccount_BringsNobodyIn(string how)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno");
        var (_, secret) = await app.CreateLinkAsync(alice);
        using var unknown = await app.AcceptAsync(bruno.Login.AccessToken, new string('A', 43));
        using (var ended = await app.SendAsync(
            HttpMethod.Post, $"/api/v1/identity/guests/{alice.Session.UserId}/{how}", app.Login.AccessToken))
        {
            ended.IsSuccessStatusCode.Should().BeTrue();
        }

        using var actual = await app.AcceptAsync(bruno.Login.AccessToken, secret);

        actual.StatusCode.Should().Be(HttpStatusCode.Gone);
        (await UnlockTrustTests.ShapeAsync(actual)).Should().Be(await UnlockTrustTests.ShapeAsync(unknown));
        if (how == "pause")
        {
            using var resumed = await app.SendAsync(
                HttpMethod.Post, $"/api/v1/identity/guests/{alice.Session.UserId}/resume", app.Login.AccessToken);
            resumed.IsSuccessStatusCode.Should().BeTrue();
            using var again = await app.AcceptAsync(bruno.Login.AccessToken, secret);
            again.StatusCode.Should().Be(HttpStatusCode.OK);
        }
    }

    /// <summary>An account from before the modules were granted one by one: the list of who uses a module always has it.</summary>
    [Theory]
    [InlineData("module", HttpStatusCode.Gone)]
    [InlineData("module, pause", HttpStatusCode.Gone)]
    [InlineData("pause", HttpStatusCode.Gone)]
    [InlineData("nothing", HttpStatusCode.OK)]
    public async Task ALinkOfAnOlderAccount_BringsSomebodyInOnlyWhileItHasTheModule(string lost, HttpStatusCode expected)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno");
        await using (var identity = Identity.IdentityApp.CreateContext(app.App.Database.OwnerConnection))
        {
            await identity.Users.Where(u => u.Id == alice.Session.UserId)
                .ExecuteUpdateAsync(set => set.SetProperty(u => u.PredatesModuleInvites, true), Ct);
        }

        var (_, secret) = await app.CreateLinkAsync(alice);
        if (lost.Contains("module", StringComparison.Ordinal))
        {
            using var taken = await PcMemberAccessTests.TakeTheModuleAsync(app, alice.Session);
            taken.IsSuccessStatusCode.Should().BeTrue();
        }

        if (lost.Contains("pause", StringComparison.Ordinal))
        {
            using var paused = await app.SendAsync(
                HttpMethod.Post, $"/api/v1/identity/guests/{alice.Session.UserId}/pause", app.Login.AccessToken);
            paused.IsSuccessStatusCode.Should().BeTrue();
        }

        using var actual = await app.AcceptAsync(bruno.Login.AccessToken, secret);

        actual.StatusCode.Should().Be(expected);
    }

    [Fact]
    public async Task TwoAccountsAcceptingAtOnce_OnlyOneGetsThePc()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno");
        var carla = await app.PersonAsync("Carla");
        var (_, secret) = await app.CreateLinkAsync(alice);

        var answers = await Task.WhenAll(
            app.AcceptAsync(bruno.Login.AccessToken, secret), app.AcceptAsync(carla.Login.AccessToken, secret));

        answers.Select(a => a.StatusCode).Should().BeEquivalentTo([HttpStatusCode.OK, HttpStatusCode.Gone]);
        (await app.ItemsAsync(alice.Bearer, alice.Pc.Id, "members")).Should().ContainSingle();
        foreach (var answer in answers)
        {
            answer.Dispose();
        }
    }

    [Fact]
    public async Task Accepting_NeedsThePcModule_AndGrowsNoPermission()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var without = await app.PersonAsync("Bruno", "module:tv");
        var moduleOnly = await app.PersonAsync("Carla", "module:pc");
        var (_, secret) = await app.CreateLinkAsync(alice, "screen", "power");

        using (var refused = await app.AcceptAsync(without.Login.AccessToken, secret))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        using (var accepted = await app.AcceptAsync(moduleOnly.Login.AccessToken, secret))
        {
            accepted.StatusCode.Should().Be(HttpStatusCode.OK, "the refused attempt did not use the link up");
        }

        var (control, _) = await app.OpenChannelAsync(alice, moduleOnly.Login.AccessToken);
        using var screen = await app.SendAsync(
            HttpMethod.Post, $"{PcSharingApp.Prefix}/rtc/offer?pcId={alice.Pc.Id}", moduleOnly.Login.AccessToken,
            PcSharingApp.AttachedOffer("screen", control));
        screen.StatusCode.Should().Be(HttpStatusCode.Forbidden, "the share has the screen and the account does not have pc:screen");
        await app.NothingReachedAsync(alice);
    }

    [Fact]
    public async Task CreatingALink_AsksForTheConfirmation_AndRefusesWhatCannotBeShared()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        foreach (var scopes in new[] { new[] { "files" }, ["control", "unlock"], ["Screen"] })
        {
            using var invalid = await app.CreateLinkRawAsync(alice.Bearer, alice.Pc.Id, scopes);
            invalid.StatusCode.Should().Be(HttpStatusCode.BadRequest, string.Join(',', scopes));
        }

        using (var missing = await app.SendAsync(HttpMethod.Post, PcSharingApp.PcUrl(alice.Pc.Id, "share-links"), alice.Bearer, new { }))
        {
            missing.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        }

        var fresh = await app.App.LoginAsync(alice.Session);
        using (var unconfirmed = await app.CreateLinkRawAsync(fresh.AccessToken, alice.Pc.Id, "control"))
        {
            (await unconfirmed.ShouldBeProblemAsync(HttpStatusCode.Forbidden, "step-up-required")).GetProperty("action").GetString().Should().Be("devices.pair-self");
        }

        using (var administrator = await app.CreateLinkRawAsync(app.Login.AccessToken, app.Agent.Id, "control"))
        {
            (await administrator.ShouldBeProblemAsync(HttpStatusCode.Forbidden, "step-up-required")).GetProperty("action").GetString().Should().Be("tv.bind-agent");
        }

        (await app.ItemsAsync(alice.Bearer, alice.Pc.Id, "share-links")).Should().BeEmpty();
    }

    [Fact]
    public async Task TheLiveLinksOfAPcAreLimited_AndTheSecretIsStoredOnlyAsAHash()
    {
        await using var app = await PcSharingApp.StartAsync(
            postgres, new() { ["Modules:Devices:PcSharing:MaxLinksPerPc"] = "2", ["Modules:Devices:PcSharing:LinkHours"] = "3" });
        await using var alice = await app.OwnerAsync("Alice");
        var (firstId, secret) = await app.CreateLinkAsync(alice);
        await app.CreateLinkAsync(alice);

        using (var refused = await app.CreateLinkRawAsync(alice.Bearer, alice.Pc.Id, "control"))
        {
            await refused.ShouldBeProblemAsync(HttpStatusCode.Conflict, "pc-too-many-share-links");
        }

        using (var revoke = await app.SendAsync(
            HttpMethod.Delete, PcSharingApp.PcUrl(alice.Pc.Id, $"share-links/{firstId}"), alice.Bearer))
        {
            revoke.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        await app.CreateLinkAsync(alice);
        await using var db = app.App.Db();
        var stored = await db.PcShareLinks.AsNoTracking().SingleAsync(l => l.Id == firstId, Ct);
        stored.SecretHash.Should().Equal(System.Security.Cryptography.SHA256.HashData(System.Buffers.Text.Base64Url.DecodeFromChars(secret)));
        (stored.ExpiresAt - stored.CreatedAt).Should().Be(TimeSpan.FromHours(3));
        app.App.Logs.Lines.Should().NotContain(line => line.Contains(secret));
    }

    [Fact]
    public async Task WhoDoesNotOwnThePc_GetsNotFound_OnEveryRouteOfTheOwner()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        await using var bruno = await app.OwnerAsync("Bruno");
        await app.ShareAsync(alice, bruno.Bearer, "screen", "power");
        var (linkId, _) = await app.CreateLinkAsync(alice);
        (HttpMethod Method, string Path, object? Body)[] routes =
        [
            (HttpMethod.Post, "share-links", PcSharingApp.Scopes("control")),
            (HttpMethod.Get, "share-links", null),
            (HttpMethod.Delete, $"share-links/{linkId}", null),
            (HttpMethod.Get, "members", null),
            (HttpMethod.Put, $"members/{bruno.Session.UserId}", PcSharingApp.Scopes("control")),
            (HttpMethod.Delete, $"members/{bruno.Session.UserId}", null),
            (HttpMethod.Get, "history", null),
        ];

        foreach (var bearer in new[] { bruno.Bearer, app.Login.AccessToken })
        {
            foreach (var (method, rest, body) in routes)
            {
                using var actual = await app.SendAsync(method, PcSharingApp.PcUrl(alice.Pc.Id, rest), bearer, body);
                using var expected = await app.SendAsync(method, PcSharingApp.PcUrl(Guid.NewGuid(), rest), bearer, body);
                actual.StatusCode.Should().Be(HttpStatusCode.NotFound, rest);
                (await UnlockTrustTests.ShapeAsync(actual)).Should().Be(await UnlockTrustTests.ShapeAsync(expected), rest);
            }
        }

        using var throughOwn = await app.SendAsync(
            HttpMethod.Delete, PcSharingApp.PcUrl(bruno.Pc.Id, $"share-links/{linkId}"), bruno.Bearer);
        throughOwn.StatusCode.Should().Be(HttpStatusCode.NotFound, "a link of another PC is not revoked through an own one");
        (await app.ItemsAsync(alice.Bearer, alice.Pc.Id, "share-links")).Should().ContainSingle();
        (await app.ItemsAsync(alice.Bearer, alice.Pc.Id, "members")).Should().ContainSingle()
            .Which.Texts("scopes").Should().Equal("control", "screen", "power");
    }

    [Fact]
    public async Task ALinkOlderThanTheRemoval_IsRefusedToWhoWasRemoved_AndServesAnotherAccount()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno");
        var carla = await app.PersonAsync("Carla");
        await app.ShareAsync(alice, bruno.Login.AccessToken);
        var (_, older) = await app.CreateLinkAsync(alice);
        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        using (var removed = await app.SendAsync(
            HttpMethod.Delete, PcSharingApp.PcUrl(alice.Pc.Id, $"members/{bruno.UserId}"), alice.Bearer))
        {
            removed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        using (var refused = await app.AcceptAsync(bruno.Login.AccessToken, older))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.Gone);
        }

        using (var accepted = await app.AcceptAsync(carla.Login.AccessToken, older))
        {
            accepted.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        await app.ShareAsync(alice, bruno.Login.AccessToken, "power");
        (await app.ItemsAsync(alice.Bearer, alice.Pc.Id, "members"))
            .Single(m => m.GetProperty("userId").GetGuid() == bruno.UserId).Texts("scopes").Should().Equal("control", "power");
    }

    [Fact]
    public async Task ALinkOlderThanTheRemoval_StaysRefused_AfterTheAccessComesBack()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno");
        var carla = await app.PersonAsync("Carla");
        await app.ShareAsync(alice, bruno.Login.AccessToken);
        var (_, older) = await app.CreateLinkAsync(alice, "power");
        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        using (var removed = await app.SendAsync(
            HttpMethod.Delete, PcSharingApp.PcUrl(alice.Pc.Id, $"members/{bruno.UserId}"), alice.Bearer))
        {
            removed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        await app.ShareAsync(alice, bruno.Login.AccessToken, "screen");

        using (var refused = await app.AcceptAsync(bruno.Login.AccessToken, older))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.Gone);
        }

        (await app.ItemsAsync(alice.Bearer, alice.Pc.Id, "members")).Should().ContainSingle()
            .Which.Texts("scopes").Should().Equal("control", "screen");
        using var accepted = await app.AcceptAsync(carla.Login.AccessToken, older);
        accepted.StatusCode.Should().Be(HttpStatusCode.OK, "the link stays valid for anybody else");
    }

    [Fact]
    public async Task ARemovalRecordedByThePreviousVersion_StillCounts_AfterTheAccessComesBack()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, bruno.Login.AccessToken);
        var (_, older) = await app.CreateLinkAsync(alice, "power");
        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        var now = app.App.Time.GetUtcNow();
        await using (var db = app.App.Db())
        {
            (await db.PcMembers.ExecuteUpdateAsync(set => set.SetProperty(m => m.RemovedAt, now), Ct)).Should().Be(1);
            (await db.PcMembers.IgnoreQueryFilters().SingleAsync(Ct)).LastRemovedAt.Should().BeNull();
        }

        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        await app.ShareAsync(alice, bruno.Login.AccessToken, "screen");

        using var refused = await app.AcceptAsync(bruno.Login.AccessToken, older);
        refused.StatusCode.Should().Be(HttpStatusCode.Gone);
        await using var after = app.App.Db();
        (await after.PcMembers.SingleAsync(Ct)).LastRemovedAt.Should().BeCloseTo(now, TimeSpan.FromMilliseconds(1));
    }

    [Fact]
    public async Task AMemberWhoAcceptsAnotherLink_AddsItsScopesAndLosesNone()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, bruno.Login.AccessToken, "power");

        await app.ShareAsync(alice, bruno.Login.AccessToken, "screen");

        (await app.ItemsAsync(alice.Bearer, alice.Pc.Id, "members")).Should().ContainSingle()
            .Which.Texts("scopes").Should().Equal("control", "screen", "power");
        (await app.ItemsAsync(alice.Bearer, alice.Pc.Id, "share-links")).Should().BeEmpty();
    }

    [Fact]
    public async Task TheDailyCleanup_DeletesOnlyWhatEndedLongAgo()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno");
        var carla = await app.PersonAsync("Carla");
        await app.ShareAsync(alice, bruno.Login.AccessToken);
        await app.ShareAsync(alice, carla.Login.AccessToken, "power");
        await PcMemberAccessTests.ScheduleAsync(app, alice, carla.Login.AccessToken);
        using (var removed = await app.SendAsync(
            HttpMethod.Delete, PcSharingApp.PcUrl(alice.Pc.Id, $"members/{bruno.UserId}"), alice.Bearer))
        {
            removed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        app.App.Time.Advance(TimeSpan.FromDays(29));
        await CleanAsync();
        await using (var after = app.App.Db())
        {
            (await after.PcMemberShutdowns.AnyAsync(Ct)).Should().BeFalse("its hour has passed");
        }

        await RemainingAsync(2, bruno.UserId, carla.UserId);

        app.App.Time.Advance(TimeSpan.FromDays(2));
        await CleanAsync();
        await RemainingAsync(0, carla.UserId);

        // Moving the clock also wakes the scheduled cleanup, which may delete the rows first: only what is left is checked.
        async Task CleanAsync()
        {
            await using var scope = app.App.Services.CreateAsyncScope();
            var job = scope.ServiceProvider.GetServices<UniOver.BuildingBlocks.Persistence.AuditPurgeJob>()
                .Single(j => j.Name == "devices_pc_sharing");
            await job.RunAsync(scope.ServiceProvider, Ct);
        }

        async Task RemainingAsync(int links, params Guid[] members)
        {
            await using var db = app.App.Db();
            (await db.PcShareLinks.CountAsync(Ct)).Should().Be(links);
            (await db.PcMembers.IgnoreQueryFilters().Select(m => m.UserId).ToListAsync(Ct)).Should().BeEquivalentTo(members);
        }
    }

    private static async Task<string> NameAsync(TransportApp app, Guid userId)
    {
        await using var identity = Identity.IdentityApp.CreateContext(app.App.Database.OwnerConnection);
        return await identity.Users.Where(u => u.Id == userId).Select(u => u.DisplayName).SingleAsync(Ct);
    }
}
