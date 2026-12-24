using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Fido2NetLib;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Hosting.Internal;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Identity.Passkeys;

/// <summary>Certificates and origins of the Android app used by the passkey tests.</summary>
internal static class AndroidApp
{
    public const string SettingName = PasskeyOptions.SectionName + ":AndroidCertSha256";

    /// <summary>Origin of the certificate in <c>assetlinks.json</c>, computed outside the product code.</summary>
    public const string Origin = "android:apk-key-hash:94IVGhjmvD_yKiAf9Vj9gz_rISAYIDSj3sauq0GxK_w";

    /// <summary>A made-up certificate (bytes 0 to 31) and its origin.</summary>
    public const string OtherFingerprint =
        "00:01:02:03:04:05:06:07:08:09:0A:0B:0C:0D:0E:0F:10:11:12:13:14:15:16:17:18:19:1A:1B:1C:1D:1E:1F";

    public const string OtherOrigin = "android:apk-key-hash:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";

    public static string RepositoryFile(params string[] path)
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            if (File.Exists(Path.Combine(dir.FullName, "modules.json")))
            {
                return Path.Combine([dir.FullName, .. path]);
            }
        }

        throw new InvalidOperationException("Repository root not found.");
    }
}

/// <summary>The accepted origins, checked with real registrations and assertions and without a database.</summary>
public sealed class AndroidAppOriginTests
{
    private const string Site = "https://app.example";
    private const string RpId = "app.example";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static IConfiguration DefaultSettings() => new ConfigurationBuilder()
        .AddJsonFile(AndroidApp.RepositoryFile("apps", "api", "src", "UniOver.Host", "appsettings.json"))
        .Build();

    private static WebAuthn Create(CapturingLoggerProvider logs, params string[] fingerprints)
    {
        var settings = new Dictionary<string, string?>
        {
            [PasskeyOptions.SectionName + ":RpId"] = RpId,
            [PasskeyOptions.SectionName + ":Origins:0"] = Site,
        };
        for (var i = 0; i < fingerprints.Length; i++)
        {
            settings[$"{AndroidApp.SettingName}:{i}"] = fingerprints[i];
        }

        return Create(logs, new ConfigurationBuilder().AddInMemoryCollection(settings).Build());
    }

    private static WebAuthn Create(CapturingLoggerProvider logs, IConfiguration configuration)
    {
        var options = new PasskeyOptions();
        configuration.GetSection(PasskeyOptions.SectionName).Bind(options);
        using var factory = LoggerFactory.Create(builder => builder.AddProvider(logs));
        return new WebAuthn(
            Options.Create(options),
            new HostingEnvironment { EnvironmentName = Environments.Production },
            factory.CreateLogger<WebAuthn>());
    }

    /// <summary>Whether a registration and, for a passkey made on the site, a confirmation from <paramref name="origin"/> pass.</summary>
    private static async Task<(bool Registers, bool Confirms)> TryAsync(WebAuthn webAuthn, string origin, string rpId = RpId)
    {
        var user = User.Create("owner@uniover.test", "Owner", "hash", DateTimeOffset.UnixEpoch);

        using var fromOrigin = new VirtualAuthenticator(rpId, origin);
        var registers = await SucceedsAsync(() => RegisterAsync(webAuthn, user, fromOrigin));

        using var authenticator = new VirtualAuthenticator(RpId, Site);
        var registered = await RegisterAsync(webAuthn, user, authenticator);
        var passkey = Passkey.Create(
            user.Id, registered.Id, registered.PublicKey, registered.SignCount, registered.AaGuid, "Phone", null, DateTimeOffset.UnixEpoch);
        authenticator.Origin = origin;
        var assertionOptions = webAuthn.CreateAssertionOptions([passkey]);
        var assertion = Convert<AuthenticatorAssertionRawResponse>(authenticator.CreateAssertion(Json(assertionOptions.ToJson())));
        var confirms = await SucceedsAsync(() => webAuthn.VerifyAssertionAsync(assertion, assertionOptions, passkey, Ct));

        return (registers, confirms);
    }

    private static Task<Fido2NetLib.Objects.RegisteredPublicKeyCredential> RegisterAsync(
        WebAuthn webAuthn, User user, VirtualAuthenticator authenticator)
    {
        var options = webAuthn.CreateRegistrationOptions(user, []);
        var response = Convert<AuthenticatorAttestationRawResponse>(authenticator.CreateAttestation(Json(options.ToJson())));
        return webAuthn.VerifyRegistrationAsync(response, options, (_, _) => Task.FromResult(true), Ct);
    }

    private static async Task<bool> SucceedsAsync(Func<Task> verify)
    {
        try
        {
            await verify();
            return true;
        }
        catch (Fido2VerificationException)
        {
            return false;
        }
    }

    private static JsonElement Json(string json) => JsonDocument.Parse(json).RootElement.Clone();

    private static T Convert<T>(object response) => JsonSerializer.Deserialize<T>(JsonSerializer.Serialize(response))!;

    [Fact]
    public void Default_IsTheCertificateOfAssetLinks()
    {
        using var links = JsonDocument.Parse(
            File.ReadAllText(AndroidApp.RepositoryFile("apps", "web", "public", ".well-known", "assetlinks.json")));
        var published = links.RootElement.EnumerateArray()
            .SelectMany(statement => statement.GetProperty("target").GetProperty("sha256_cert_fingerprints").EnumerateArray())
            .Select(fingerprint => fingerprint.GetString());

        var configured = DefaultSettings().GetSection(AndroidApp.SettingName).Get<string[]>();

        configured.Should().NotBeNullOrEmpty();
        configured.Should().Equal(published);
    }

    [Fact]
    public async Task DefaultSettings_AcceptTheAppAndTheSite()
    {
        using var logs = new CapturingLoggerProvider();
        var configuration = new ConfigurationBuilder()
            .AddConfiguration(DefaultSettings())
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                [PasskeyOptions.SectionName + ":RpId"] = RpId,
                [PasskeyOptions.SectionName + ":Origins:0"] = Site,
            })
            .Build();
        var webAuthn = Create(logs, configuration);

        (await TryAsync(webAuthn, AndroidApp.Origin)).Should().Be((true, true));
        (await TryAsync(webAuthn, Site)).Should().Be((true, true));
        (await TryAsync(webAuthn, AndroidApp.OtherOrigin)).Should().Be((false, false));
        logs.Lines.Should().BeEmpty();
    }

    [Fact]
    public async Task EveryListedCertificate_IsAccepted_InUpperOrLowerCase()
    {
        using var logs = new CapturingLoggerProvider();
        var webAuthn = Create(
            logs, DefaultSettings().GetSection(AndroidApp.SettingName + ":0").Value!, $" {AndroidApp.OtherFingerprint.ToLowerInvariant()} ");

        (await TryAsync(webAuthn, AndroidApp.Origin)).Should().Be((true, true));
        (await TryAsync(webAuthn, AndroidApp.OtherOrigin)).Should().Be((true, true));
        logs.Lines.Should().BeEmpty();
    }

    [Theory]
    [InlineData]
    [InlineData("")]
    [InlineData("  ")]
    public async Task WithoutCertificates_OnlyTheSiteIsAccepted(params string[] fingerprints)
    {
        using var logs = new CapturingLoggerProvider();
        var webAuthn = Create(logs, fingerprints);

        (await TryAsync(webAuthn, AndroidApp.Origin)).Should().Be((false, false));
        (await TryAsync(webAuthn, Site)).Should().Be((true, true));
        logs.Lines.Should().BeEmpty();
    }

    [Theory]
    [InlineData("https://other.example")]
    [InlineData("*")]
    [InlineData(AndroidApp.OtherOrigin)]
    [InlineData("00:01:02")]
    [InlineData("000102030405060708090A0B0C0D0E0F101112131415161718191A1B1C1D1E1F")]
    [InlineData("0G:01:02:03:04:05:06:07:08:09:0A:0B:0C:0D:0E:0F:10:11:12:13:14:15:16:17:18:19:1A:1B:1C:1D:1E:1F")]
    [InlineData(AndroidApp.OtherFingerprint + ":20")]
    public async Task InvalidCertificate_IsLogged_AndAcceptsNothingNew(string invalid)
    {
        using var logs = new CapturingLoggerProvider();
        var webAuthn = Create(logs, invalid);

        (await TryAsync(webAuthn, Site)).Should().Be((true, true));
        (await TryAsync(webAuthn, "https://other.example")).Should().Be((false, false));
        (await TryAsync(webAuthn, AndroidApp.OtherOrigin)).Should().Be((false, false));
        (await TryAsync(webAuthn, "android:apk-key-hash:" + invalid)).Should().Be((false, false));
        logs.Lines.Should().ContainSingle()
            .Which.Should().Contain(AndroidApp.SettingName + ":0").And.NotContain(invalid);
    }

    [Fact]
    public async Task InvalidCertificate_DoesNotDisableTheValidOnes()
    {
        using var logs = new CapturingLoggerProvider();
        var webAuthn = Create(logs, "00:01:02", AndroidApp.OtherFingerprint);

        (await TryAsync(webAuthn, AndroidApp.OtherOrigin)).Should().Be((true, true));
        logs.Lines.Should().ContainSingle();
    }

    [Fact]
    public async Task TheAppOrigin_StillNeedsTheRelyingPartyOfTheSite()
    {
        using var logs = new CapturingLoggerProvider();
        var webAuthn = Create(logs, AndroidApp.OtherFingerprint);

        var (registers, _) = await TryAsync(webAuthn, AndroidApp.OtherOrigin, rpId: "other.example");

        registers.Should().BeFalse();
    }

    [Fact]
    public void Certificates_DoNotReplaceTheOriginOfTheSite()
    {
        using var logs = new CapturingLoggerProvider();
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            [PasskeyOptions.SectionName + ":RpId"] = RpId,
            [AndroidApp.SettingName + ":0"] = AndroidApp.OtherFingerprint,
        }).Build();
        var webAuthn = Create(logs, configuration);

        var act = () => webAuthn.CreateAssertionOptions([]);

        act.Should().Throw<InvalidOperationException>();
    }
}

/// <summary>The same rule through the endpoints, with the settings the host ships.</summary>
[Collection(PostgresGroup.Name)]
public sealed class AndroidAppPasskeyTests(PostgresFixture postgres)
{
    [Fact]
    public async Task App_RegistersAndConfirms_WithTheDefaultSettings()
    {
        await using var app = await PasskeyApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        using var authenticator = new VirtualAuthenticator(origin: AndroidApp.Origin);

        await app.RegisterAsync(login, authenticator);
        using var confirmed = await app.ConfirmAsync(login, authenticator, PasskeyApp.DangerousAction);
        using var done = await app.CallDangerousAsync(login);

        confirmed.StatusCode.Should().Be(HttpStatusCode.OK);
        done.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Theory]
    [InlineData(AndroidApp.OtherOrigin, null)]
    [InlineData(AndroidApp.Origin, "")]
    public async Task App_IsRefused_WithAnotherCertificate_OrWithTheSettingEmpty(string origin, string? setting)
    {
        var extra = new Dictionary<string, string?>();
        if (setting is not null)
        {
            extra[AndroidApp.SettingName + ":0"] = setting;
        }

        await using var app = await PasskeyApp.StartAsync(postgres, new PasskeyAppOptions { Extra = extra });
        var login = await app.LoginAsync();
        using var fromApp = new VirtualAuthenticator(origin: origin);
        using var fromSite = new VirtualAuthenticator();

        var (challengeId, options) = await app.BeginRegistrationAsync(login);
        using var registration = await app.CompleteRegistrationRawAsync(login, challengeId, fromApp.CreateAttestation(options));
        registration.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        await app.RegisterAsync(login, fromSite);
        fromSite.Origin = origin;
        using var confirmation = await app.ConfirmAsync(login, fromSite, PasskeyApp.DangerousAction);
        using var blocked = await app.CallDangerousAsync(login);

        confirmation.IsSuccessStatusCode.Should().BeFalse();
        blocked.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }
}
