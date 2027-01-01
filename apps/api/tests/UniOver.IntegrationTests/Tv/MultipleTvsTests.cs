using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// TVs diferentes podem dividir a API sem dividir controle, atalhos ou histórico. O agente falso recebe o contrato de
/// verdade, por isso uma seleção errada de TV aparece como comando no computador errado.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed partial class MultipleTvsTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static readonly string[] RestrictedApps = ["com.exemplo.video"];

    private static readonly string[] CinemaOnly = ["com.exemplo.cinema"];

    private static readonly string[] CinemaAndNetflix = ["com.exemplo.cinema", "com.netflix.ninja"];

    private static readonly string[] NotAPackage = ["sem ponto"];

    private static readonly string[] Repeated = ["com.exemplo.a", "com.exemplo.a"];

    private static readonly string[] SystemApp = ["com.android.settings"];

    private static readonly string[] TooManyApps = [.. Enumerable.Range(0, 51).Select(i => $"com.exemplo.app{i}")];

    private static readonly string[] GuestWithEveryAction = ["module:tv", "tv:control", "tv:power", "tv:launch", "tv:edit-shortcuts"];

    private static async Task<VirtualAuthenticator> ConfirmedOwnerAsync(TvApp app)
    {
        var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, "tv.bind-agent");
        return authenticator;
    }

    private static async Task<Guid> BindDefaultAsync(TvApp app)
    {
        using var response = await app.SendAsync(HttpMethod.Put, "/api/v1/tv/config/agent", new { agentSlug = app.Agent.Slug });
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        await using var db = app.Db();
        return (await db.Tvs.AsNoTracking().SingleAsync(t => t.IsDefault, Ct)).Id;
    }

    private static async Task<Guid> CreateTvAsync(TvApp app, string agentSlug, string name)
    {
        using var response = await app.PostAsync("/api/v1/tv/tvs", new { agentSlug, name });
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await TvApp.JsonAsync(response)).GetProperty("id").GetGuid();
    }

    private static async Task SetMembersAsync(TvApp app, Guid tvId, params Guid[] userIds)
    {
        using var response = await app.SendAsync(HttpMethod.Put, $"/api/v1/tv/tvs/{tvId}/members", new { userIds });
        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    private static async Task<Guid> OwnerIdAsync(TvApp app)
    {
        await using var identity = app.Identity();
        return await identity.Users.Where(user => user.Email == app.OwnerEmail).Select(user => user.Id).SingleAsync(Ct);
    }
























}
