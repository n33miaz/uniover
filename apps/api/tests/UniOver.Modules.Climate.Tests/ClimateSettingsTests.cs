using System.Security.Cryptography;
using System.Text;
using AwesomeAssertions;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using UniOver.Modules.Climate.Infrastructure;

namespace UniOver.Modules.Climate.Tests;

public class ClimateSettingsTests
{
    private const string Token = "token-de-mentira";

    private static readonly Guid Alice = Guid.NewGuid();

    private static string NewKey() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));

    private sealed class Host(string name) : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = name;
        public string ApplicationName { get; set; } = "teste";
        public string ContentRootPath { get; set; } = "/";
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }

    private static bool Valid(ClimateModuleOptions options, string environment = "Production") =>
        ClimateModuleOptions.IsValid(options, new Host(environment));

    [Fact]
    public void The_module_is_off_in_the_code_and_the_default_is_valid()
    {
        new ClimateModuleOptions().Enabled.Should().BeFalse();
        Valid(new ClimateModuleOptions()).Should().BeTrue();
        new ClimateModuleOptions().ReplaceUnreadableKey.Should().BeFalse();
    }

    [Theory]
    [InlineData("Production", false)]
    [InlineData("Staging", false)]
    [InlineData("Development", true)]
    [InlineData("Testing", true)]
    public void Only_development_and_tests_accept_the_simulated_provider(string environment, bool valid) =>
        Valid(new ClimateModuleOptions { Provider = ClimateProviderKind.Simulated }, environment).Should().Be(valid);

    [Fact]
    public void A_malformed_value_stops_the_start()
    {
        Valid(new ClimateModuleOptions { TokenKey = NewKey(), ApiKey = "chave" }).Should().BeTrue();
        Valid(new ClimateModuleOptions { TokenKey = "não é base64" }).Should().BeFalse();
        Valid(new ClimateModuleOptions { TokenKey = Convert.ToBase64String(new byte[16]) }).Should().BeFalse();
        Valid(new ClimateModuleOptions { TokenKey = Convert.ToBase64String(new byte[33]) }).Should().BeFalse();
        Valid(new ClimateModuleOptions { ApiKey = "com\nquebra" }).Should().BeFalse();
        Valid(new ClimateModuleOptions { CacheSeconds = 0 }).Should().BeFalse();
        Valid(new ClimateModuleOptions { BusySeconds = 1 }).Should().BeFalse();
    }

    [Fact]
    public void The_token_opens_only_for_its_account_with_its_key_and_untouched()
    {
        var key = RandomNumberGenerator.GetBytes(32);
        var encrypted = ClimateTokenKeys.Protect(key, Alice, Token);

        Encoding.UTF8.GetString(encrypted).Should().NotContain(Token);
        Open(key, Alice, encrypted).Should().Be(Token);
        ClimateTokenKeys.Protect(key, Alice, Token).Should().NotEqual(encrypted, "cada cifra tem o seu nonce");
        Open(key, Guid.NewGuid(), encrypted).Should().BeNull("a cifra é vinculada à conta");
        Open(RandomNumberGenerator.GetBytes(32), Alice, encrypted).Should().BeNull();
        Open(key, Alice, encrypted[..10]).Should().BeNull();
        for (var i = 0; i < encrypted.Length; i++)
        {
            var changed = (byte[])encrypted.Clone();
            changed[i] ^= 1;
            Open(key, Alice, changed).Should().BeNull($"byte {i}");
        }
    }

    private static string? Open(byte[] key, Guid userId, byte[] encrypted) =>
        ClimateCipher.Open(key, userId.ToByteArray(), encrypted) is { } plain ? Encoding.UTF8.GetString(plain) : null;
}
