using System.Net.Http.Json;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Identity.Households;

internal sealed record Person(Guid UserId, string Email, string Token, Guid SessionId);

/// <summary>Accounts that already exist, signed in over HTTP, and the household routes as the app calls them.</summary>
internal sealed class HouseholdKit(PasskeyApp app) : IAsyncDisposable
{
    public const string Route = "/api/v1/identity/household";
    public const string InviteAction = "identity.household-invite";
    public const string ManageAction = "identity.household-manage";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public PasskeyApp App { get; } = app;

    public static Task<HouseholdKit> StartAsync(PostgresFixture postgres, params (string Name, string Value)[] settings) =>
        StartAsync(postgres, configure: null, database: null, settings);

    public static async Task<HouseholdKit> StartAsync(
        PostgresFixture postgres, Action<IServiceCollection>? configure, TestDatabase? database, params (string Name, string Value)[] settings) =>
        new(await PasskeyApp.StartAsync(postgres, new PasskeyAppOptions
        {
            ConfigureServices = configure,
            Database = database,
            Extra = settings.ToDictionary(s => s.Name, s => (string?)s.Value),
        }));

    /// <summary>An account that is not a guest, with every household action already confirmed unless told otherwise.</summary>
    public async Task<Person> PersonAsync(string name, bool confirmed = true)
    {
        var person = await SignInAsync(name, User.Create);
        if (confirmed)
        {
            await ConfirmAsync(person);
        }

        return person;
    }

    /// <summary>An active guest account, signed in.</summary>
    public Task<Person> GuestAsync() => SignInAsync("Convidado", User.CreateGuest);

    private async Task<Person> SignInAsync(string name, Func<string, string, string, DateTimeOffset, User> create)
    {
        var email = $"{Guid.NewGuid():N}@uniover.test";
        var password = IdentityApp.NewPassword();
        var hash = App.Services.GetRequiredService<PasswordService>().Hash(password);
        var user = create(email, name, hash, App.Time.GetUtcNow());
        await using (var db = App.Db())
        {
            db.Users.Add(user);
            await db.SaveChangesAsync(Ct);
        }

        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/v1/identity/auth/login")
        {
            Content = JsonContent.Create(new { email, password }),
        };
        request.Headers.Add(IdentityApp.ClientHeader, "web");
        using var response = await App.Client.SendAsync(request, Ct);
        response.EnsureSuccessStatusCode();
        var token = (await PasskeyApp.JsonAsync(response)).GetProperty("accessToken").GetString()!;
        return new Person(user.Id, email, token, Guid.Parse(new JsonWebToken(token).GetClaim("sid").Value));
    }

    public async Task ConfirmAsync(Person person)
    {
        await using var db = App.Db();
        foreach (var action in new[] { InviteAction, ManageAction })
        {
            db.StepUpConfirmations.Add(StepUpConfirmation.Create(
                person.UserId, person.SessionId, action, App.Time.GetUtcNow(), TimeSpan.FromDays(3)));
        }

        await db.SaveChangesAsync(Ct);
    }

    public Task<HttpResponseMessage> SendAsync(string method, string path, Person? who, object? body = null) =>
        App.SendAsync(new HttpMethod(method), Route + path, body, who?.Token);

    public async Task<int> StatusAsync(string method, string path, Person? who, object? body = null)
    {
        using var response = await SendAsync(method, path, who, body);
        return (int)response.StatusCode;
    }

    public async Task<JsonElement> OkAsync(string method, string path, Person who, object? body = null)
    {
        using var response = await SendAsync(method, path, who, body);
        ((int)response.StatusCode).Should().Be(200, await response.Content.ReadAsStringAsync(Ct));
        return await PasskeyApp.JsonAsync(response);
    }

    public Task<JsonElement> CreateAsync(Person owner, string name = "Casa") => OkAsync("POST", "", owner, new { name });

    public async Task<(Guid Id, string Token)> InviteAsync(Person owner)
    {
        var body = await OkAsync("POST", "/invites", owner);
        return (body.GetProperty("id").GetGuid(), body.GetProperty("token").GetString()!);
    }

    public Task<int> AcceptAsync(Person? who, string? token) => StatusAsync("POST", "/invites/accept", who, new { token });

    public async Task JoinAsync(Person owner, Person member) =>
        (await AcceptAsync(member, (await InviteAsync(owner)).Token)).Should().Be(200);

    public async Task<IReadOnlyList<Guid>> MembersAsync(Person who) =>
        [.. (await OkAsync("GET", "", who)).GetProperty("members").EnumerateArray().Select(m => m.GetProperty("userId").GetGuid())];

    public ValueTask DisposeAsync() => App.DisposeAsync();
}
