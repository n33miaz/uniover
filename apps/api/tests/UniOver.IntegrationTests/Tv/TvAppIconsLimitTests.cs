using System.Globalization;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Tvs;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.IntegrationTests.Tv;

/// <summary>What an account keeps in <c>tv.app_icons</c> is bounded, in rows and in bytes, whatever its TVs report.</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvAppIconsLimitTests(PostgresFixture postgres)
{
    private const int IconBytes = 120;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static byte[] Png()
    {
        var data = new byte[IconBytes];
        new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A }.CopyTo(data, 0);
        return data;
    }

    private static Task<TvApp> StartAsync(PostgresFixture postgres, string setting, int value) => TvApp.StartAsync(
        postgres,
        new TvAppOptions
        {
            Settings = new Dictionary<string, string?> { [$"Modules:Tv:{setting}"] = value.ToString(CultureInfo.InvariantCulture) },
        });

    private static async Task SaveAsync(TvApp app, Guid tvId, params string[] packages)
    {
        await using var db = app.Db();
        foreach (var package in packages)
        {
            var shortcut = Shortcut.Create(tvId, package, "Filmes", 1, app.Time.GetUtcNow());
            shortcut.SetIcon(new ShortcutIcon(ShortcutIcon.Png, Png()), app.Time.GetUtcNow());
            db.Shortcuts.Add(shortcut);
        }

        await db.SaveChangesAsync(Ct);
    }

    /// <summary>Sends the list as the agent does and waits until it is stored; the icons are kept in the same transaction.</summary>
    private static async Task ReportAsync(TvApp app, FakeAgent agent, Guid tvId, params string[] packages)
    {
        var apps = new JsonArray([.. packages.Select(package => (JsonNode)new JsonObject
        {
            ["package"] = package,
            ["label"] = "Filmes",
            ["icon"] = new JsonObject { ["mime"] = "image/png", ["data"] = Convert.ToBase64String(Png()) },
        })]);
        await agent.SendTextAsync(agent.Envelope("tv.apps.v2", new JsonObject { ["apps"] = apps, ["at"] = "2026-10-20T12:00:00Z" }));
        await TvApp.WaitUntilAsync(
            async () =>
            {
                await using var db = app.Db();
                return await db.Shortcuts.CountAsync(s => s.TvId == tvId && packages.Contains(s.Package), Ct) == packages.Length;
            },
            packages[0]);
    }

    private static async Task<List<string>> KeptAsync(TvApp app)
    {
        await using var db = app.Db();
        return await db.AppIcons.AsNoTracking().OrderBy(i => i.Package).Select(i => i.Package).ToListAsync(Ct);
    }

    [Theory]
    [InlineData("AppIconsPerOwner", 3)]
    [InlineData("AppIconBytesPerOwner", 3 * IconBytes)]
    public async Task ReportsOfNewPackages_KeepOnlyTheNewestWithinTheLimit(string setting, int value)
    {
        await using var app = await StartAsync(postgres, setting, value);
        await using var agent = await app.ConnectAndWaitAsync();
        var house = await TvRouteOwnership.HouseTvAsync(app);
        await ReportAsync(app, agent, house, "com.exemplo.a", "com.exemplo.b");
        app.Time.Advance(TimeSpan.FromMinutes(1));

        await ReportAsync(app, agent, house, "com.exemplo.c", "com.exemplo.d");

        (await KeptAsync(app)).Should().HaveCount(3).And.Contain(["com.exemplo.c", "com.exemplo.d"], "the newest stay");
    }

    [Fact]
    public async Task RemovingATv_KeepsTheLimit_AndTheNewestRows()
    {
        await using var app = await StartAsync(postgres, "AppIconsPerOwner", 3);
        using var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, TvRouteOwnership.PasskeyAction);
        var house = await TvRouteOwnership.HouseTvAsync(app);
        var other = await TvRouteOwnership.TvOfAsync(app, await TvRouteOwnership.AdministratorIdAsync(app), "Quarto");
        await using var agent = await app.ConnectAndWaitAsync();
        await ReportAsync(app, agent, house, "com.exemplo.a", "com.exemplo.b");
        app.Time.Advance(TimeSpan.FromMinutes(1));
        await SaveAsync(app, other, "com.exemplo.c", "com.exemplo.d");

        using var removed = await app.SendAsync(HttpMethod.Delete, $"{TvRouteOwnership.TvsUrl}/{other}");

        removed.IsSuccessStatusCode.Should().BeTrue();
        (await KeptAsync(app)).Should().HaveCount(3).And.Contain(["com.exemplo.c", "com.exemplo.d"]);
    }

    [Fact]
    public async Task TwoTvsReportingAtOnce_DoNotPassTheLimit()
    {
        await using var app = await StartAsync(postgres, "AppIconBytesPerOwner", 3 * IconBytes);
        var owner = await TvRouteOwnership.AdministratorIdAsync(app);
        var first = await TvRouteOwnership.TvOfAsync(app, owner, "Sala");
        var second = await TvRouteOwnership.TvOfAsync(app, owner, "Quarto");
        string[] ofFirst = ["com.exemplo.a", "com.exemplo.b"];
        string[] ofSecond = ["com.exemplo.c", "com.exemplo.d"];
        await SaveAsync(app, first, ofFirst);
        await SaveAsync(app, second, ofSecond);
        await using var one = app.Services.CreateAsyncScope();
        await using var two = app.Services.CreateAsyncScope();
        await using var oneTransaction = await one.ServiceProvider.GetRequiredService<TvDbContext>().Database.BeginTransactionAsync(Ct);
        await using var twoTransaction = await two.ServiceProvider.GetRequiredService<TvDbContext>().Database.BeginTransactionAsync(Ct);
        await one.ServiceProvider.GetRequiredService<TvAppIcons>().KeepNewAsync(owner, first, ofFirst, Ct);

        // The first has not committed: the second must not count the rows without seeing those of the first.
        var other = two.ServiceProvider.GetRequiredService<TvAppIcons>().KeepNewAsync(owner, second, ofSecond, Ct);
        await Task.WhenAny(other, Task.Delay(TimeSpan.FromSeconds(2), Ct));
        await oneTransaction.CommitAsync(Ct);
        await other;
        await twoTransaction.CommitAsync(Ct);

        (await KeptAsync(app)).Should().HaveCount(3);
    }
}
