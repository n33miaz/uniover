using System.Net;
using System.Net.Http.Headers;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// Owner requests that write TV data must not outlive the removal of that TV (PR #361, orphan rows after removing a TV). The
/// removal is simulated by this test holding an uncommitted DELETE of the TV row: a writer that takes the TV row lock parks
/// behind it and finds the TV gone after the commit; a writer that skips the lock finishes at once and leaves an orphan.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvRemovalWritersTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed record Setup(TvApp App, VirtualAuthenticator Authenticator, Guid TvId) : IAsyncDisposable
    {
        public async ValueTask DisposeAsync()
        {
            Authenticator.Dispose();
            await App.DisposeAsync();
        }
    }

    private async Task<Setup> StartAsync()
    {
        var app = await TvApp.StartAsync(postgres);
        var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await using var db = app.Db();
        var tv = await db.Tvs.SingleAsync(t => t.IsDefault, Ct);
        return new Setup(app, authenticator, tv.Id);
    }

    /// <summary>An open transaction that has deleted the TV row and not yet committed, as a removal in flight would.</summary>
    private sealed class RemovalInFlight : IAsyncDisposable
    {
        private readonly NpgsqlConnection connection;
        private readonly NpgsqlTransaction transaction;

        private RemovalInFlight(NpgsqlConnection connection, NpgsqlTransaction transaction)
        {
            this.connection = connection;
            this.transaction = transaction;
        }

        public static async Task<RemovalInFlight> BeginAsync(TvApp app, Guid tvId)
        {
            var connection = new NpgsqlConnection(app.Database.OwnerConnection);
            await connection.OpenAsync(Ct);
            var transaction = await connection.BeginTransactionAsync(Ct);
            await using var delete = new NpgsqlCommand("DELETE FROM tv.tvs WHERE id = @id", connection, transaction);
            delete.Parameters.AddWithValue("id", tvId);
            (await delete.ExecuteNonQueryAsync(Ct)).Should().Be(1);
            return new RemovalInFlight(connection, transaction);
        }

        public Task CommitAsync() => transaction.CommitAsync(Ct);

        public async ValueTask DisposeAsync()
        {
            await transaction.DisposeAsync();
            await connection.DisposeAsync();
        }
    }

    /// <summary>Waits until the request is parked on a database lock, or has already finished (no lock taken).</summary>
    private static Task WaitUntilParkedOrDoneAsync(TvApp app, Task request) => TvApp.WaitUntilAsync(async () =>
    {
        if (request.IsCompleted)
        {
            return true;
        }

        await using var connection = new NpgsqlConnection(app.Database.OwnerConnection);
        await connection.OpenAsync(Ct);
        await using var command = new NpgsqlCommand(
            "SELECT count(*) FROM pg_locks WHERE NOT granted", connection);
        return (long)(await command.ExecuteScalarAsync(Ct))! > 0;
    }, "request parked behind the removal");

    private static readonly string[] VolumeOnly = ["volume_up"];

    private static readonly object LayoutBody = new
    {
        name = "Sala", buttonSize = "large", showMedia = true, showChannel = false,
        startPage = "last", padSpeed = "normal", pillLayout = "row",
        extraKeys = new[] { "INPUT" }, dismissedSuggestions = Array.Empty<string>(),
    };

    private static async Task<HttpResponseMessage> RaceAsync(Setup setup, Func<Task<HttpResponseMessage>> send)
    {
        await using var removal = await RemovalInFlight.BeginAsync(setup.App, setup.TvId);
        var request = send();
        await WaitUntilParkedOrDoneAsync(setup.App, request);
        await removal.CommitAsync();
        return await request.WaitAsync(FakeAgent.Patience, Ct);
    }

    [Theory]
    [InlineData("POST")]
    [InlineData("PUT")]
    public async Task LayoutWrite_BehindARemovalInFlight_IsNotFound_AndLeavesNoLayout(string method)
    {
        await using var setup = await StartAsync();
        using var response = await RaceAsync(setup, () => setup.App.SendAsync(
            new HttpMethod(method), $"/api/v1/tv/layout?tvId={setup.TvId}", LayoutBody));

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
        await using var db = setup.App.Db();
        (await db.TvLayouts.CountAsync(x => x.TvId == setup.TvId, Ct)).Should().Be(0);
    }

    [Fact]
    public async Task LivreConfigSave_BehindARemovalInFlight_LeavesNoLivreRow()
    {
        await using var setup = await StartAsync();
        var config = new
        {
            clock = new { enabled = true, size = "small", format = "24h", seconds = false, date = true },
            wallpaper = new { type = "gradient", colors = new[] { "#1B2440", "#3A2D5C" }, angle = 90, dim = 0.25 },
            apps = new { mode = "all", items = Array.Empty<string>(), hidden = Array.Empty<string>(), showFactory = false },
            icons = new { size = "medium", labels = "always" },
            builtin = new { settings = true, sleep = false },
            sleep = new { maxMinutes = 30 },
        };
        using var response = await RaceAsync(setup, () => setup.App.SendAsync(
            HttpMethod.Put, $"/api/v1/tv/livre/config?tvId={setup.TvId}", config));

        // O tratador suprime a gravação depois da remoção e responde 200: a falha antes de gravar não pode passar.
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        await using var db = setup.App.Db();
        (await db.TvLivre.CountAsync(x => x.TvId == setup.TvId, Ct)).Should().Be(0, $"the save answered {(int)response.StatusCode}");
    }

    [Fact]
    public async Task LivrePhotoSave_BehindARemovalInFlight_LeavesNoLivreRow()
    {
        await using var setup = await StartAsync();
        var photo = TvJpeg.Build(640, 360, 70_000);
        using var response = await RaceAsync(setup, () =>
        {
            var request = new HttpRequestMessage(HttpMethod.Put, $"/api/v1/tv/livre/photo?tvId={setup.TvId}")
            {
                Content = new ByteArrayContent(photo),
            };
            request.Content.Headers.ContentType = new MediaTypeHeaderValue("image/jpeg");
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", setup.App.Login.AccessToken);
            request.Headers.Add("X-Forwarded-For", TvApp.ClientIp);
            return setup.App.Client.SendAsync(request, Ct);
        });

        // O tratador suprime a gravação depois da remoção e responde 204: a falha antes de gravar não pode passar.
        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await using var db = setup.App.Db();
        (await db.TvLivre.CountAsync(x => x.TvId == setup.TvId, Ct)).Should().Be(0, $"the save answered {(int)response.StatusCode}");
    }

    [Fact]
    public async Task SiriTokenCreate_BehindARemovalInFlight_IsNotFound_AndCreatesNoKey()
    {
        await using var setup = await StartAsync();
        await setup.App.ConfirmOwnerActionAsync(setup.Authenticator, TvAuth.SiriTokenAction);
        using var response = await RaceAsync(setup, () => setup.App.SendAsync(
            HttpMethod.Post, "/api/v1/tv/siri/tokens",
            new { name = "iPhone", tvId = setup.TvId, actions = VolumeOnly }));

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
        await using var db = setup.App.Db();
        (await db.SiriTokens.CountAsync(x => x.TvId == setup.TvId, Ct)).Should().Be(0);
    }
}
