using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Identity.People;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Domain;

namespace UniOver.IntegrationTests.Identity.Guests;

/// <summary>The question the page of an invite asks before its form: can this link still be used?</summary>
[Collection(PostgresGroup.Name)]
public sealed class GuestInvitePreviewTests(PostgresFixture postgres)
{
    private const string PreviewRoute = "/api/v1/identity/guest-invites/preview";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task AUsableInvite_AnswersOnlyWhenItExpires()
    {
        await using var app = await PasskeyApp.StartAsync(postgres);
        var now = app.Time.GetUtcNow();
        var (_, token) = await GuestSeed.InsertInviteAsync(app.Database, now);

        using var response = await PreviewAsync(app.Client, token);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Headers.CacheControl!.NoStore.Should().BeTrue();
        var body = await PasskeyApp.JsonAsync(response);
        body.EnumerateObject().Select(p => p.Name).Should().Equal("expiresAt");
        body.GetProperty("expiresAt").GetDateTimeOffset().Should().Be(now.AddHours(48));
    }

    [Fact]
    public async Task EveryDeadLink_GetsTheSameAnswer_WhichIsTheOneOfTheAcceptance()
    {
        await using var app = await PasskeyApp.StartAsync(postgres, ManyRequests());
        var now = app.Time.GetUtcNow();
        var (_, expired) = await GuestSeed.InsertInviteAsync(app.Database, now, validFor: TimeSpan.FromHours(1));
        var (_, used) = await GuestSeed.InsertInviteAsync(app.Database, now);
        var (revokedId, revoked) = await GuestSeed.InsertInviteAsync(app.Database, now);
        using (var accepted = await AcceptAsync(app.Client, used))
        {
            accepted.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await using (var db = app.Db())
        {
            (await db.GuestInvites.SingleAsync(i => i.Id == revokedId, Ct)).Revoke(now);
            await db.SaveChangesAsync(Ct);
        }

        app.Time.Advance(TimeSpan.FromHours(1));
        using var reference = await AcceptAsync(app.Client, used);
        var expected = await AnswerAsync(reference);
        expected.Status.Should().Be(HttpStatusCode.Gone);

        var unknown = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).Replace('+', '-').Replace('/', '_').TrimEnd('=');
        foreach (var (name, token) in new (string, string?)[]
        {
            ("unknown", unknown), ("expired", expired), ("used", used), ("revoked", revoked), ("malformed", "!!!"), ("short", "abc"),
            ("long", new string('A', 65)), ("blank", " "), ("absent", null),
        })
        {
            using var response = await PreviewAsync(app.Client, token);
            (await AnswerAsync(response)).Should().Be(expected, name);
        }
    }

    [Fact]
    public async Task TheLastSecondCounts_AndTheInstantOfTheExpiryDoesNot()
    {
        await using var app = await PasskeyApp.StartAsync(postgres);
        var (_, token) = await GuestSeed.InsertInviteAsync(app.Database, app.Time.GetUtcNow());

        app.Time.Advance(TimeSpan.FromHours(48) - TimeSpan.FromSeconds(1));
        using var before = await PreviewAsync(app.Client, token);
        app.Time.Advance(TimeSpan.FromSeconds(1));
        using var after = await PreviewAsync(app.Client, token);

        before.StatusCode.Should().Be(HttpStatusCode.OK);
        after.StatusCode.Should().Be(HttpStatusCode.Gone);
    }

    [Fact]
    public async Task AnInviteWhoseCreatorCanNoLongerGiveIt_IsDeadInThePreviewAndInTheAcceptance()
    {
        await using var app = await PeopleKit.StartAsync(postgres);
        var owner = await app.LoginAsync();
        var manager = await PeopleKit.ManagerAsync(app, owner, "Alice", AccessPermissions.TvModule);
        var (_, token) = await GuestSeed.InsertInviteAsync(
            app.Database, app.Time.GetUtcNow(), permissions: [AccessPermissions.TvModule], createdBy: manager.UserId);

        using var before = await PreviewAsync(app.Client, token);

        // Only the grant goes: the invite itself stays pending.
        await using (var db = app.Db())
        {
            await db.UserGrants.Where(g => g.UserId == manager.UserId).ExecuteDeleteAsync(Ct);
        }

        using var after = await PreviewAsync(app.Client, token);
        using var acceptance = await AcceptAsync(app.Client, token);

        before.StatusCode.Should().Be(HttpStatusCode.OK);
        after.StatusCode.Should().Be(HttpStatusCode.Gone);
        (await AnswerAsync(after)).Should().Be(await AnswerAsync(acceptance));
    }

    [Fact]
    public async Task PreviewingTwice_WritesNothing_AndTheAcceptanceStillWorks()
    {
        await using var app = await PasskeyApp.StartAsync(postgres);
        var (inviteId, token) = await GuestSeed.InsertInviteAsync(app.Database, app.Time.GetUtcNow());
        var before = await StateAsync(app, inviteId);

        using var first = await PreviewAsync(app.Client, token);
        using var second = await PreviewAsync(app.Client, token);
        var after = await StateAsync(app, inviteId);
        using var accepted = await AcceptAsync(app.Client, token);

        first.StatusCode.Should().Be(HttpStatusCode.OK);
        (await second.Content.ReadAsByteArrayAsync(Ct)).Should().Equal(await first.Content.ReadAsByteArrayAsync(Ct));
        after.Should().Be(before, "neither the row of the invite nor the audit changes");
        accepted.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task ThePreviewAndTheAcceptance_ShareOneLimitPerAddress()
    {
        await using var app = await PasskeyApp.StartAsync(postgres, new PasskeyAppOptions
        {
            Extra = new Dictionary<string, string?> { ["RateLimiting:guest-invite:Permitted"] = "3" },
        });

        for (var i = 0; i < 3; i++)
        {
            using var allowed = await PreviewAsync(app.Client, "abc");
            allowed.StatusCode.Should().Be(HttpStatusCode.Gone);
        }

        using var preview = await PreviewAsync(app.Client, "abc");
        using var acceptance = await AcceptAsync(app.Client, "abc");

        preview.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
        preview.Headers.RetryAfter.Should().NotBeNull();
        acceptance.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
    }

    [Fact]
    public async Task WithoutTheClientHeader_Returns400_LikeTheAcceptance()
    {
        await using var app = await PasskeyApp.StartAsync(postgres);
        var (_, token) = await GuestSeed.InsertInviteAsync(app.Database, app.Time.GetUtcNow());

        using var response = await PreviewAsync(app.Client, token, clientHeader: false);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task NoLogLine_NorAuditRow_CarriesTheSecret()
    {
        await using var app = await PasskeyApp.StartAsync(postgres);
        var (_, token) = await GuestSeed.InsertInviteAsync(app.Database, app.Time.GetUtcNow());
        var unknown = (token[0] == 'A' ? 'B' : 'A') + token[1..];

        using var usable = await PreviewAsync(app.Client, token);
        using var dead = await PreviewAsync(app.Client, unknown);

        usable.StatusCode.Should().Be(HttpStatusCode.OK);
        dead.StatusCode.Should().Be(HttpStatusCode.Gone);
        await using var db = app.Db();
        var audit = (await db.LoginAudit.ToListAsync(Ct)).Select(a => $"{a.Event}|{a.Detail}|{a.Ip}|{a.UserAgent}");
        app.Logs.Lines.Should().Contain(l => l.Contains(PreviewRoute, StringComparison.Ordinal), "the requests were logged");
        string[] written = [.. app.Logs.Lines, .. audit];
        foreach (var secret in new[] { token, unknown })
        {
            written.Should().NotContain(l => l.Contains(secret, StringComparison.Ordinal));
        }
    }

    private static PasskeyAppOptions ManyRequests() => new()
    {
        Extra = new Dictionary<string, string?> { ["RateLimiting:guest-invite:Permitted"] = "100" },
    };

    private static async Task<HttpResponseMessage> PreviewAsync(HttpClient client, string? token, bool clientHeader = true)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, PreviewRoute) { Content = JsonContent.Create(new { token }) };
        if (clientHeader)
        {
            request.Headers.Add(IdentityApp.ClientHeader, "web");
        }

        return await client.SendAsync(request, Ct);
    }

    private static Task<HttpResponseMessage> AcceptAsync(HttpClient client, string token) =>
        GuestSeed.AcceptAsync(client, token, GuestSeed.NewEmail(), GuestSeed.NewPassword());

    /// <summary>The whole answer as text. Only <c>traceId</c> is blanked: every error has it and it is new in each request.</summary>
    private static async Task<(HttpStatusCode Status, string? ContentType, string Body)> AnswerAsync(HttpResponseMessage response)
    {
        var raw = await response.Content.ReadAsStringAsync(Ct);
        var traceId = JsonNode.Parse(raw)!["traceId"]!.GetValue<string>();
        return (response.StatusCode, response.Content.Headers.ContentType?.ToString(), raw.Replace(traceId, "-", StringComparison.Ordinal));
    }

    /// <summary>The version PostgreSQL gives the row (a new one in each write) and how many audit rows there are.</summary>
    private static async Task<(string Version, int Audit)> StateAsync(PasskeyApp app, Guid inviteId)
    {
        await using var db = app.Db();
        var version = await db.Database
            .SqlQuery<string>($"""SELECT xmin::text || '/' || ctid::text AS "Value" FROM identity.guest_invites WHERE id = {inviteId}""")
            .SingleAsync(Ct);
        return (version, await db.LoginAudit.CountAsync(Ct));
    }
}
