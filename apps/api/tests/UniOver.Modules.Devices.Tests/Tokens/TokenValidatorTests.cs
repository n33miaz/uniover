using System.Buffers.Text;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.Tokens;
using UniOver.Modules.Devices.Persistence;

namespace UniOver.Modules.Devices.Tests.Tokens;

/// <summary>
/// O que os dois validadores decidem sem o banco. A origem está sempre bloqueada: um token com a nossa forma para no teto (Throttled)
/// e um sem ela nem chega a ele (Unknown). O banco destes testes não existe, então uma consulta a mais faria o teste falhar.
/// </summary>
public sealed class TokenValidatorTests
{
    private const string Device = DeviceSecrets.TokenPrefix;
    private const string Presence = DeviceSecrets.PresenceTokenPrefix;
    private const string Origin = "origem";

    /// <summary>O maior texto aceito, prefixo incluído.</summary>
    private const int MaxLength = 80;

    private static readonly TimeSpan RetryAfter = TimeSpan.FromSeconds(42);

    private readonly BlockedGuard _guard = new();

    [Theory]
    [InlineData(Device, null)]
    [InlineData(Device, "")]
    [InlineData(Device, "   ")]
    [InlineData(Presence, null)]
    [InlineData(Presence, "")]
    [InlineData(Presence, "   ")]
    public async Task AMissingToken_IsUnknown_AndDoesNotCountAgainstTheOrigin(string validator, string? token) =>
        await ShouldBeRefusedByItsFormAsync(validator, token);

    [Theory]
    [InlineData(Device, Presence)]
    [InlineData(Device, "UO_DEV_")]
    [InlineData(Device, " uo_dev_")]
    [InlineData(Device, "")]
    [InlineData(Presence, Device)]
    [InlineData(Presence, "UO_PRS_")]
    [InlineData(Presence, " uo_prs_")]
    [InlineData(Presence, "")]
    public async Task ATokenWithAnotherPrefix_IsUnknown(string validator, string prefix) =>
        await ShouldBeRefusedByItsFormAsync(validator, prefix + Secret(32));

    [Theory]
    [InlineData(Device, 0)]
    [InlineData(Device, 31)]
    [InlineData(Device, 33)]
    [InlineData(Presence, 0)]
    [InlineData(Presence, 31)]
    [InlineData(Presence, 33)]
    public async Task ASecretOfAnotherSize_IsUnknown(string validator, int bytes) =>
        await ShouldBeRefusedByItsFormAsync(validator, validator + Secret(bytes));

    [Theory]
    [InlineData(Device, '!')]
    [InlineData(Device, '+')]
    [InlineData(Presence, '!')]
    [InlineData(Presence, '+')]
    public async Task ASecretWithACharacterOutsideTheAlphabet_IsUnknown(string validator, char character) =>
        await ShouldBeRefusedByItsFormAsync(validator, validator + character + Secret(32)[1..]);

    [Theory]
    [InlineData(Device)]
    [InlineData(Presence)]
    public async Task ATokenOneCharacterPastTheLimit_IsUnknown_AndOneAtTheLimitIsLookedUp(string validator)
    {
        // Os espaços do fim não mudam o segredo lido: só o tamanho do texto separa os dois casos.
        var longest = (validator + Secret(32)).PadRight(MaxLength);

        await ShouldBeRefusedByItsFormAsync(validator, longest + " ");
        (await ValidateAsync(validator, longest)).Check.Should().Be(TokenCheck.Throttled);
    }

    [Theory]
    [InlineData(Device)]
    [InlineData(Presence)]
    public async Task AWellFormedToken_FromABlockedOrigin_IsThrottled_WithTheWaitOfTheGuard_AndNoNewFailure(string validator)
    {
        var result = await ValidateAsync(validator, validator + Secret(32));

        result.Should().Be(DeviceTokenValidation.Throttled(RetryAfter));
        result.IsValid.Should().BeFalse();
        _guard.Asked.Should().Equal(Origin);
        _guard.Failures.Should().BeEmpty();
    }

    private static string Secret(int bytes) => Base64Url.EncodeToString(new byte[bytes]);

    private async Task ShouldBeRefusedByItsFormAsync(string validator, string? token)
    {
        (await ValidateAsync(validator, token)).Should().Be(DeviceTokenValidation.Unknown);
        _guard.Asked.Should().BeEmpty();
        _guard.Failures.Should().BeEmpty();
    }

    private async Task<DeviceTokenValidation> ValidateAsync(string validator, string? token)
    {
        await using var db = new DevicesDbContext(new DbContextOptionsBuilder<DevicesDbContext>()
            .UseNpgsql("Host=modelo.invalid;Database=modelo").Options);
        var ct = TestContext.Current.CancellationToken;
        return validator == Device
            ? await new DeviceTokenValidator(db, EmptyCache(), _guard).ValidateAsync(token, Origin, ct)
            : await new PresenceTokenValidator(db, _guard).ValidateAsync(token, Origin, ct);
    }

    private static InMemoryDeviceTokenCache EmptyCache() => new(TimeProvider.System, Options.Create(new DevicesModuleOptions()));

    private sealed class BlockedGuard : IDeviceTokenAttemptGuard
    {
        public List<string> Asked { get; } = [];

        public List<string> Failures { get; } = [];

        public bool IsBlocked(string clientKey, out TimeSpan retryAfter)
        {
            Asked.Add(clientKey);
            retryAfter = RetryAfter;
            return true;
        }

        public void RecordFailure(string clientKey) => Failures.Add(clientKey);
    }
}
