using System.Security.Cryptography;
using System.Text;
using AwesomeAssertions;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using UniOver.Modules.Climate.Infrastructure;

namespace UniOver.Modules.Climate.Tests;

public class ClimateSettingsTests
{
    private const string Token = "token-de-mentira";

    private static readonly Guid Alice = Guid.NewGuid();

    private static string NewKey() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));

    private static ClimateTokenProtector Protector(string key) => new(Options.Create(new ClimateModuleOptions { TokenKey = key }));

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
    public void The_module_is_off_by_default_and_the_default_is_valid()
    {
        new ClimateModuleOptions().Enabled.Should().BeFalse();
        Valid(new ClimateModuleOptions()).Should().BeTrue();
        Protector(string.Empty).Available.Should().BeFalse();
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
        var key = NewKey();
        var encrypted = Protector(key).Protect(Alice, Token);

        Encoding.UTF8.GetString(encrypted).Should().NotContain(Token);
        Protector(key).Unprotect(Alice, encrypted).Should().Be(Token);
        Protector(key).Protect(Alice, Token).Should().NotEqual(encrypted, "cada cifra tem o seu nonce");
        Protector(key).Unprotect(Guid.NewGuid(), encrypted).Should().BeNull("a cifra é vinculada à conta");
        Protector(NewKey()).Unprotect(Alice, encrypted).Should().BeNull();
        Protector(string.Empty).Unprotect(Alice, encrypted).Should().BeNull();
        Protector(key).Unprotect(Alice, encrypted[..10]).Should().BeNull();
        for (var i = 0; i < encrypted.Length; i++)
        {
            var changed = (byte[])encrypted.Clone();
            changed[i] ^= 1;
            Protector(key).Unprotect(Alice, changed).Should().BeNull($"byte {i}");
        }
    }
}
