using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Http;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Training;

namespace UniOver.IntegrationTests.Host.Climate;

/// <summary>
/// O Host real com o módulo de Clima ligado e a nuvem do fabricante em memória. O namespace fica sob <c>Host</c> porque a
/// partição de testes da API só aceita os namespaces já declarados.
/// </summary>
internal static class ClimateKit
{
    public const string Base = "/api/v1/climate";
    public const string Token = "token-de-mentira-0123456789";
    public const string ApiKey = "chave-de-mentira";

    /// <summary>O nome do cliente HTTP que o módulo registra: só o transporte dele é trocado.</summary>
    private const string HttpClientName = "climate-maker";

    public static Dictionary<string, string?> Settings() => new()
    {
        ["Modules:Climate:Enabled"] = "true",
        ["Modules:Climate:ApiKey"] = ApiKey,
        ["Modules:Climate:TokenKey"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)),
    };

    public static Task<TrainingApp> StartAsync(PostgresFixture postgres, FakeMaker maker, Dictionary<string, string?>? settings = null) =>
        TrainingApp.StartAsync(postgres, new TrainingAppOptions
        {
            FakeClock = true,
            Extra = settings ?? Settings(),
            ConfigureServices = services => services.Configure<HttpClientFactoryOptions>(
                HttpClientName, http => http.HttpMessageHandlerBuilderActions.Add(builder => builder.PrimaryHandler = maker)),
        });

    public static async Task<string> OwnerAsync(TrainingApp app) => (await app.LoginAsync()).AccessToken;

    public static async Task<string> GuestAsync(TrainingApp app, string label, int ip, params string[] permissions)
    {
        GuestSession guest = await app.NewGuestAsync(label, permissions, ip);
        return guest.Login.AccessToken;
    }

    public static Task<HttpResponseMessage> ConnectAsync(TrainingApp app, string bearer, string token = Token, string country = "BR") =>
        app.SendAsync(HttpMethod.Put, Base + "/connection", new { token, country }, bearer);

    public static async Task ConnectedAsync(TrainingApp app, string bearer)
    {
        using var response = await ConnectAsync(app, bearer);
        response.StatusCode.Should().Be(HttpStatusCode.NoContent, await TextAsync(response));
    }

    public static async Task<JsonElement> UnitsAsync(TrainingApp app, string bearer) =>
        await OkAsync(app.SendAsync(HttpMethod.Get, Base + "/units", bearer: bearer));

    public static async Task<string> IdOfAsync(TrainingApp app, string bearer, string name) =>
        Unit(await UnitsAsync(app, bearer), name).GetProperty("id").GetString()!;

    public static JsonElement Unit(JsonElement body, string name) =>
        body.GetProperty("units").EnumerateArray().Single(u => u.GetProperty("name").GetString() == name);

    public static Task<HttpResponseMessage> ControlAsync(TrainingApp app, string bearer, string id, object change) =>
        app.SendAsync(HttpMethod.Post, $"{Base}/units/{id}/state", change, bearer);

    public static async Task<JsonElement> OkAsync(Task<HttpResponseMessage> pending)
    {
        using var response = await pending;
        response.StatusCode.Should().Be(HttpStatusCode.OK, await TextAsync(response));
        return await TrainingApp.JsonAsync(response);
    }

    public static async Task ProblemAsync(Task<HttpResponseMessage> pending, HttpStatusCode status, string code)
    {
        using var response = await pending;
        var text = await TextAsync(response);
        response.StatusCode.Should().Be(status, text);
        text.Should().Contain("https://uniover.app/problems/" + code);
        text.Should().NotContain("detalhe-do-fabricante");
    }

    public static Task<string> TextAsync(HttpResponseMessage response) =>
        response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
}
