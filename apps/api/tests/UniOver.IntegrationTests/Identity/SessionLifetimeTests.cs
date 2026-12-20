using System.Globalization;
using System.Net;
using AwesomeAssertions;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity;

namespace UniOver.IntegrationTests.Identity;

/// <summary>
/// Tempos da sessão passados à mão para o host. Os testes do mecanismo fixam os valores que medem (assim não dependem
/// do <c>appsettings.json</c>); os de comportamento usam os padrões do próprio módulo.
/// </summary>
internal static class SessionLifetimes
{
    /// <summary>Janela deslizante de 14 dias, teto de 90 e recuperação de 10 min: os números que os testes do mecanismo medem.</summary>
    public static IdentityAppOptions Pinned() => With(slidingDays: 14, absoluteDays: 90, recoverySeconds: 600);

    /// <summary>Os padrões de <see cref="IdentityModuleOptions"/>, por cima do que o <c>appsettings.json</c> disser.</summary>
    public static IdentityAppOptions ModuleDefaults()
    {
        var defaults = new IdentityModuleOptions();
        return With(defaults.RefreshSlidingDays, defaults.RefreshAbsoluteDays, defaults.RefreshRecoverySeconds);
    }

    private static IdentityAppOptions With(int slidingDays, int absoluteDays, int recoverySeconds) => new()
    {
        Extra = new Dictionary<string, string?>
        {
            ["Modules:Identity:RefreshSlidingDays"] = slidingDays.ToString(CultureInfo.InvariantCulture),
            ["Modules:Identity:RefreshAbsoluteDays"] = absoluteDays.ToString(CultureInfo.InvariantCulture),
            ["Modules:Identity:RefreshRecoverySeconds"] = recoverySeconds.ToString(CultureInfo.InvariantCulture),
        },
    };
}

/// <summary>
/// O celular quase nunca sai sozinho: com os padrões do módulo, nem semanas sem abrir o app, nem meses de uso, nem uma
/// renovação perdida com o aparelho bloqueado a noite inteira levam de volta à tela de entrada.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class SessionLifetimeTests(PostgresFixture postgres)
{
    [Fact]
    public async Task APhoneLeftUnusedForAMonth_IsStillSignedIn()
    {
        await using var app = await IdentityApp.StartAsync(postgres, SessionLifetimes.ModuleDefaults());
        var login = await app.LoginAsync();

        app.Time.Advance(TimeSpan.FromDays(30));
        using var response = await app.RefreshRawAsync(login.RefreshSecret);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        IdentityApp.Cookies(response).Single().Get("max-age")
            .Should().Be(TimeSpan.FromDays(60).TotalSeconds.ToString(CultureInfo.InvariantCulture));
    }

    [Fact]
    public async Task SomeoneWhoOpensTheAppEveryMonth_IsStillSignedInAfterAQuarter()
    {
        await using var app = await IdentityApp.StartAsync(postgres, SessionLifetimes.ModuleDefaults());
        var secret = (await app.LoginAsync()).RefreshSecret;

        for (var day = 30; day <= 150; day += 30)
        {
            app.Time.Advance(TimeSpan.FromDays(30));
            using var response = await app.RefreshRawAsync(secret);
            response.StatusCode.Should().Be(HttpStatusCode.OK, $"dia {day}");
            secret = IdentityApp.Cookies(response).Single().Value;
        }
    }

    [Fact]
    public async Task ARenewalLostWhileThePhoneSleptAllNight_IsRecoveredInTheMorning()
    {
        await using var app = await IdentityApp.StartAsync(postgres, SessionLifetimes.ModuleDefaults());
        using var device = new TestDevice();
        var login = await app.LoginAsync(device: device);
        using (var rotated = await app.RefreshRawAsync(login.RefreshSecret))
        {
            rotated.StatusCode.Should().Be(HttpStatusCode.OK, "o servidor girou; a resposta nunca chegou ao aparelho");
        }

        app.Time.Advance(TimeSpan.FromHours(9));
        using var response = await app.RecoverAsync(login.RefreshSecret, device);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    // Com a configuração que vai para produção (o appsettings.json do host, sem nada fixado pelo teste): é ela que o
    // celular encontra, e um valor curto ali passa por cima dos padrões do módulo.
    [Fact]
    public async Task WithTheShippedSettings_APhoneLeftUnusedForAMonth_IsStillSignedIn()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var login = await app.LoginAsync();

        app.Time.Advance(TimeSpan.FromDays(30));
        using var response = await app.RefreshRawAsync(login.RefreshSecret);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task WithTheShippedSettings_ARenewalLostWhileThePhoneSleptAllNight_IsRecoveredInTheMorning()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var login = await app.LoginAsync(device: device);
        using (var rotated = await app.RefreshRawAsync(login.RefreshSecret))
        {
            rotated.StatusCode.Should().Be(HttpStatusCode.OK, "o servidor girou; a resposta nunca chegou ao aparelho");
        }

        app.Time.Advance(TimeSpan.FromHours(9));
        using var response = await app.RecoverAsync(login.RefreshSecret, device);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }
}
