using AwesomeAssertions;
using UniOver.Modules.Tv.Domain;

namespace UniOver.Modules.Tv.Tests.Domain;

public class ConfiguredTvTests
{
    private static readonly DateTimeOffset Now = new(2026, 10, 21, 12, 0, 0, TimeSpan.Zero);
    private static readonly Guid Admin = Guid.NewGuid();

    [Fact]
    public void DetectedBrandNamesTheTvAndTheNicknameOnlyChangesItsDisplay()
    {
        var tv = ConfiguredTv.CreateDefault(null, "pc-tv", Admin, Now);
        tv.SetHardware("TCL", "S65A", []);
        tv.Name.Should().Be("TCL");
        tv.Nickname.Should().BeNull();
        tv.Rebind(tv.AgentSlug, "Den", Admin, Now);
        tv.Name.Should().Be("Den");
        tv.StandardName.Should().Be("TCL");
        tv.Model.Should().Be("S65A");
        tv.Rebind(tv.AgentSlug, "", Admin, Now);
        tv.Name.Should().Be("TCL");
        var other = ConfiguredTv.Create(null, "pc-other", false, Admin, Now);
        other.SetHardware("TCL", "S65A", [tv.StandardName]);
        other.StandardName.Should().Be("TCL 2");
    }

    [Fact]
    public void FirstBrandKeepsAModelReportedBeforeIt_InEitherOrder()
    {
        var modelFirst = ConfiguredTv.CreateDefault(null, "pc-tv", Admin, Now);
        modelFirst.SetHardware(null, "S65A", []);
        modelFirst.SetHardware("TCL", null, []);
        (modelFirst.Brand, modelFirst.Model, modelFirst.Name).Should().Be(("TCL", "S65A", "TCL"));

        var brandFirst = ConfiguredTv.CreateDefault(null, "pc-tv", Admin, Now);
        brandFirst.SetHardware("TCL", null, []);
        brandFirst.SetHardware(null, "S65A", []);
        (brandFirst.Brand, brandFirst.Model, brandFirst.Name).Should().Be(("TCL", "S65A", "TCL"));
    }

    [Fact]
    public void ADifferentBrandForgetsTheModelOfTheFormerOne()
    {
        var tv = ConfiguredTv.CreateDefault(null, "pc-tv", Admin, Now);
        tv.SetHardware("TCL", "S65A", []);
        tv.SetHardware("Samsung", null, []);
        (tv.Brand, tv.Model, tv.StandardName).Should().Be(("Samsung", null, "Samsung"));
    }

    [Fact]
    public void RebindingToAnotherComputerForgetsTheObservedHardwareButKeepsTheNickname()
    {
        var unnamed = ConfiguredTv.CreateDefault(null, "pc-tcl", Admin, Now);
        unnamed.SetHardware("TCL", "S65A", []);
        unnamed.Rebind("pc-samsung", null, Admin, Now).Should().BeTrue();
        (unnamed.Brand, unnamed.Model, unnamed.StandardName, unnamed.Name).Should().Be((null, null, ConfiguredTv.DefaultName, ConfiguredTv.DefaultName));
        unnamed.SetHardware(null, "Q60", []);
        (unnamed.Brand, unnamed.Model, unnamed.Name).Should().Be((null, "Q60", ConfiguredTv.DefaultName));

        var named = ConfiguredTv.CreateDefault("Den", "pc-tcl", Admin, Now);
        named.SetHardware("TCL", "S65A", []);
        named.Rebind("pc-samsung", null, Admin, Now);
        (named.Brand, named.Model, named.Nickname, named.Name).Should().Be((null, null, "Den", "Den"));
    }

    [Fact]
    public void RenamingWithoutChangingTheComputerKeepsTheObservedHardware()
    {
        var tv = ConfiguredTv.CreateDefault(null, "pc-tcl", Admin, Now);
        tv.SetHardware("TCL", "S65A", []);
        tv.Rebind("pc-tcl", "Den", Admin, Now);
        (tv.Brand, tv.Model, tv.StandardName, tv.Name).Should().Be(("TCL", "S65A", "TCL", "Den"));
    }

    [Theory]
    [InlineData(40, true)]
    [InlineData(41, false)]
    public void HardwareBrandLimitCountsCodePointsLikeTheContract(int count, bool accepted)
    {
        var brand = string.Concat(Enumerable.Repeat("\U00020000", count));
        ConfiguredTv.CleanHardwareLabel(brand, ConfiguredTv.BrandMax).Should().Be(accepted ? brand : null);
    }

    [Theory]
    [InlineData(80, true)]
    [InlineData(81, false)]
    public void HardwareModelLimitCountsCodePointsLikeTheContract(int count, bool accepted)
    {
        var model = string.Concat(Enumerable.Repeat("\U00020000", count));
        ConfiguredTv.CleanHardwareLabel(model, ConfiguredTv.ModelMax).Should().Be(accepted ? model : null);
    }

    [Fact]
    public void CreateDefault_IsTheDefaultTv_WithTheAdministratorAndTheTime()
    {
        var tv = ConfiguredTv.CreateDefault("  TV da sala  ", "pc-casa", Admin, Now);

        tv.IsDefault.Should().BeTrue();
        tv.Name.Should().Be("TV da sala");
        tv.AgentSlug.Should().Be("pc-casa");
        tv.UpdatedBy.Should().Be(Admin);
        tv.CreatedAt.Should().Be(Now);
        tv.UpdatedAt.Should().Be(Now);
        tv.Id.Should().NotBeEmpty();
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public void CreateDefault_WithoutAName_UsesTheDefaultName(string? name) =>
        ConfiguredTv.CreateDefault(name, "pc-casa", Admin, Now).Name.Should().Be(ConfiguredTv.DefaultName);

    [Fact]
    public void Rebind_ToAnotherAgent_ChangesItAndStampsWhoAndWhen()
    {
        var tv = ConfiguredTv.CreateDefault("TV", "pc-casa", Admin, Now);
        var other = Guid.NewGuid();
        var later = Now.AddHours(2);

        tv.Rebind("pc-novo", null, other, later).Should().BeTrue();

        tv.AgentSlug.Should().Be("pc-novo");
        tv.Name.Should().Be("TV", "nome ausente mantém o atual");
        tv.UpdatedBy.Should().Be(other);
        tv.UpdatedAt.Should().Be(later);
        tv.CreatedAt.Should().Be(Now);
    }

    [Fact]
    public void Rebind_ToTheSameAgentAndName_ChangesNothing()
    {
        var tv = ConfiguredTv.CreateDefault("TV", "pc-casa", Admin, Now);

        tv.Rebind("pc-casa", "  TV ", Guid.NewGuid(), Now.AddHours(2)).Should().BeFalse();

        tv.UpdatedAt.Should().Be(Now);
        tv.UpdatedBy.Should().Be(Admin);
    }

    [Fact]
    public void TheNameIsStoredAndCompared_NormalizedLikeAnyOtherText()
    {
        var tv = ConfiguredTv.CreateDefault("TV\U000000A0 da   sala", "pc-casa", Admin, Now);

        tv.Name.Should().Be("TV da sala");
        tv.Rebind("pc-casa", "TV da sala ", Admin, Now.AddMinutes(1)).Should().BeFalse("só os espaços mudaram");
    }

    [Theory]
    [InlineData("\U0000202Eatv")]
    [InlineData("TV\U0000200Bsala")]
    [InlineData("TV\nsala")]
    public void ANameWithInvisibleOrControlCharacters_IsNeverStored_EvenIfTheValidationWasBypassed(string name)
    {
        var tv = ConfiguredTv.CreateDefault("TV", "pc-casa", Admin, Now);

        FluentActions.Invoking(() => ConfiguredTv.CreateDefault(name, "pc-casa", Admin, Now)).Should().Throw<ArgumentException>();
        FluentActions.Invoking(() => tv.Rebind("pc-novo", name, Admin, Now)).Should().Throw<ArgumentException>();
        tv.AgentSlug.Should().Be("pc-casa", "a falha acontece antes de qualquer mudança");
    }

    [Fact]
    public void Rebind_WithOnlyANewName_IsAChange()
    {
        var tv = ConfiguredTv.CreateDefault("TV", "pc-casa", Admin, Now);

        tv.Rebind("pc-casa", "Sala", Admin, Now.AddMinutes(1)).Should().BeTrue();

        tv.Name.Should().Be("Sala");
    }

    [Fact]
    public void BackgroundAppClosing_StartsOff_AndOnlyAChangeStampsWhoAndWhen()
    {
        var tv = ConfiguredTv.CreateDefault("TV", "pc-casa", Admin, Now);
        tv.AllowBackgroundAppClosing.Should().BeFalse("a regra do dono é não mexer nos apps sem opção explícita");

        tv.SetBackgroundAppClosing(false, Guid.NewGuid(), Now.AddMinutes(1)).Should().BeFalse();
        tv.UpdatedAt.Should().Be(Now);

        var other = Guid.NewGuid();
        tv.SetBackgroundAppClosing(true, other, Now.AddMinutes(2)).Should().BeTrue();
        (tv.AllowBackgroundAppClosing, tv.UpdatedBy, tv.UpdatedAt).Should().Be((true, other, Now.AddMinutes(2)));

        tv.SetBackgroundAppClosing(false, Admin, Now.AddMinutes(3)).Should().BeTrue();
        tv.AllowBackgroundAppClosing.Should().BeFalse();
    }

    [Fact]
    public void AutoMaintenance_StartsOn_AndOnlyAChangeStampsWhoAndWhen()
    {
        var tv = ConfiguredTv.CreateDefault("TV", "pc-casa", Admin, Now);
        tv.AutoMaintenanceEnabled.Should().BeTrue("a manutenção da Samsung vem ligada por padrão");

        tv.SetAutoMaintenance(true, Guid.NewGuid(), Now.AddMinutes(1)).Should().BeFalse();
        tv.UpdatedAt.Should().Be(Now);

        var other = Guid.NewGuid();
        tv.SetAutoMaintenance(false, other, Now.AddMinutes(2)).Should().BeTrue();
        (tv.AutoMaintenanceEnabled, tv.UpdatedBy, tv.UpdatedAt).Should().Be((false, other, Now.AddMinutes(2)));

        tv.SetAutoMaintenance(true, Admin, Now.AddMinutes(3)).Should().BeTrue();
        tv.AutoMaintenanceEnabled.Should().BeTrue();
    }

    [Fact]
    public void LightSettings_StartOff_AndOnlyAChangeStampsWhoAndWhen()
    {
        var tv = ConfiguredTv.CreateDefault("TV", "pc-casa", Admin, Now);
        (tv.FocusModeEnabled, tv.ShortAnimationsEnabled).Should().Be((false, false));
        tv.BackgroundPackages().Should().BeEmpty();

        tv.SetLightSettings(null, null, null, Guid.NewGuid(), Now.AddMinutes(1)).Should().BeFalse();
        tv.SetLightSettings(false, false, [], Guid.NewGuid(), Now.AddMinutes(1)).Should().BeFalse();
        tv.UpdatedAt.Should().Be(Now);

        tv.SetLightSettings(true, null, ["com.exemplo.b", "com.exemplo.a", "com.exemplo.a"], Admin, Now.AddMinutes(2)).Should().BeTrue();
        (tv.FocusModeEnabled, tv.ShortAnimationsEnabled).Should().Be((true, false));
        tv.BackgroundPackages().Should().Equal("com.exemplo.a", "com.exemplo.b");
    }

    [Fact]
    public void FocusCatalog_StartsAsTheFactoryList_AndStoresOnlyWhatTheAdministratorChanged()
    {
        var tv = ConfiguredTv.CreateDefault("TV", "pc-casa", Admin, Now);
        tv.FocusPackages.Should().BeNull();
        tv.FocusCatalog().Should().BeEquivalentTo(ConfiguredTv.DefaultFocusPackages);

        tv.SetFocusCatalog(ConfiguredTv.DefaultFocusPackages.Reverse().ToArray(), Admin, Now.AddMinutes(1)).Should().BeFalse("é a lista de fábrica");
        tv.SetFocusCatalog(["com.exemplo.b", "com.exemplo.a", "com.exemplo.a"], Admin, Now.AddMinutes(2)).Should().BeTrue();
        tv.FocusCatalog().Should().Equal("com.exemplo.a", "com.exemplo.b");
        tv.UpdatedAt.Should().Be(Now.AddMinutes(2));
        tv.SetFocusCatalog(["com.exemplo.a", "com.exemplo.b"], Admin, Now.AddMinutes(3)).Should().BeFalse();
        tv.SetFocusCatalog([], Admin, Now.AddMinutes(4)).Should().BeTrue();
        tv.FocusCatalog().Should().BeEmpty("lista vazia vale: só o interruptor manual liga o Modo Foco");
        tv.SetFocusCatalog(ConfiguredTv.DefaultFocusPackages, Admin, Now.AddMinutes(5)).Should().BeTrue();
        tv.FocusPackages.Should().BeNull("voltar ao padrão apaga o que estava guardado");
    }

    [Theory]
    [InlineData("com.netflix.ninja", true)]
    [InlineData("com.exemplo.remote.player", true)]
    [InlineData("com.android.systemui", false)]
    [InlineData("com.google.android.tvlauncher", false)]
    [InlineData("com.tcl.sistema", false)]
    [InlineData("sem ponto", false)]
    [InlineData("", false)]
    public void FocusApp_MustLookLikeAPackage_AndNotBeASystemPart(string package, bool expected) =>
        ConfiguredTv.CanBeFocusApp(package).Should().Be(expected);

    [Fact]
    public void FocusCatalog_ListValidation_RefusesDuplicatesNullsAndTooMany()
    {
        ConfiguredTv.IsValidFocusPackages(null).Should().BeTrue();
        ConfiguredTv.IsValidFocusPackages([]).Should().BeTrue();
        ConfiguredTv.IsValidFocusPackages(["com.exemplo.a"]).Should().BeTrue();
        ConfiguredTv.IsValidFocusPackages(["com.exemplo.a", "com.exemplo.a"]).Should().BeFalse();
        ConfiguredTv.IsValidFocusPackages(["com.exemplo.a", null]).Should().BeFalse();
        ConfiguredTv.IsValidFocusPackages(Enumerable.Range(0, 51).Select(i => $"com.exemplo.app{i}").ToArray()).Should().BeFalse();
    }

    [Fact]
    public void FocusClosesBackground_StartsOff_AndOnlyAChangeCounts()
    {
        var tv = ConfiguredTv.CreateDefault("TV", "pc-casa", Admin, Now);
        tv.FocusClosesBackground.Should().BeFalse();

        tv.SetLightSettings(null, null, null, Admin, Now.AddMinutes(1), false).Should().BeFalse();
        tv.SetLightSettings(true, null, null, Admin, Now.AddMinutes(2), true).Should().BeTrue();
        (tv.FocusModeEnabled, tv.FocusClosesBackground).Should().Be((true, true));
        tv.SetLightSettings(null, null, null, Admin, Now.AddMinutes(3), true).Should().BeFalse();
        tv.SetLightSettings(null, null, null, Admin, Now.AddMinutes(4), false).Should().BeTrue();
        tv.FocusClosesBackground.Should().BeFalse();
    }

    [Theory]
    [InlineData("android")]
    [InlineData("com.android.systemui")]
    [InlineData("com.android.vending")]
    [InlineData("com.google.android.tv.remote.service")]
    [InlineData("com.google.android.tvlauncher")]
    [InlineData("com.google.android.inputmethod.latin")]
    [InlineData("com.android.providers.media")]
    [InlineData("com.tcl.launcher")]
    [InlineData("com.exemplo.remote_control")]
    [InlineData("nome invalido; rm -rf /")]
    public void LightSettings_NeverKeepASystemLauncherKeyboardOrRemoteControlPackage(string package)
    {
        var tv = ConfiguredTv.CreateDefault("TV", "pc-casa", Admin, Now);

        tv.SetLightSettings(null, null, [package, "com.exemplo.video"], Admin, Now.AddMinutes(1));

        tv.BackgroundPackages().Should().Equal("com.exemplo.video");
    }

    [Fact]
    public void IsValidRestrictedPackages_AcceptsNothingOrACleanList()
    {
        ConfiguredTv.IsValidRestrictedPackages(null).Should().BeTrue();
        ConfiguredTv.IsValidRestrictedPackages([]).Should().BeTrue();
        ConfiguredTv.IsValidRestrictedPackages(["com.exemplo.a", "com.exemplo.b"]).Should().BeTrue();
    }

    [Fact]
    public void IsValidRestrictedPackages_RefusesWhatTheAgentOrTheColumnCannotTake()
    {
        ConfiguredTv.IsValidRestrictedPackages([.. Enumerable.Range(0, 101).Select(i => $"com.exemplo.app{i}")]).Should().BeFalse();
        ConfiguredTv.IsValidRestrictedPackages([.. Enumerable.Range(0, 100).Select(i => $"com.exemplo.aplicativo.com.nome.bem.longo{i}")]).Should().BeFalse();
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("semponto")]
    [InlineData("com.exemplo; reboot")]
    [InlineData("com.android.vending")]
    [InlineData("com.google.android.tv.remote.service")]
    public void IsValidRestrictedPackages_RefusesANullInvalidOrProtectedItem(string? item)
    {
        ConfiguredTv.IsValidRestrictedPackages(["com.exemplo.a", item]).Should().BeFalse();
    }

    [Fact]
    public void IsValidRestrictedPackages_RefusesADuplicate()
    {
        ConfiguredTv.IsValidRestrictedPackages(["com.exemplo.a", "com.exemplo.a"]).Should().BeFalse();
    }

    [Fact]
    public void MayBeJoined_WaitsForTheLastAppThatForgets_PastTheWholeWait()
    {
        var wait = new TvModuleOptions().ForgettingAppWait;
        var tv = ConfiguredTv.CreateWithoutPc("Sala", "android", new string('a', 64), Admin, Now, phonesFollow: false);

        wait.Should().Be(TimeSpan.FromDays(14));
        tv.MayBeJoined(Now, wait).Should().BeFalse();
        tv.MayBeJoined(Now + wait, wait).Should().BeFalse("the limit itself still waits");
        tv.MayBeJoined(Now + wait + TimeSpan.FromSeconds(1), wait).Should().BeTrue();
    }

    [Fact]
    public void MayBeJoined_AtOnce_WhenEveryAppFollows()
    {
        ConfiguredTv.CreateWithoutPc("Sala", "android", new string('a', 64), Admin, Now, phonesFollow: true)
            .MayBeJoined(Now, TimeSpan.FromDays(14)).Should().BeTrue();
    }

    [Theory]
    [InlineData(0, false)]
    [InlineData(1, true)]
    [InlineData(365, true)]
    [InlineData(366, false)]
    public void TheWaitForAnAppThatForgets_HasLimits(int days, bool valid)
    {
        TvModuleOptions.IsValid(new TvModuleOptions { ForgettingAppDays = days }).Should().Be(valid);
    }

    [Fact]
    public void ThePcThatLeaves_IsRemembered_AndTheTvIsTheSameWhenItComesBack()
    {
        var tv = ConfiguredTv.CreateWithoutPc("Sala", "samsung", "hash", Admin, Now);
        tv.TakePc("pc-casa", "a1b2", Admin, Now);
        tv.SetHardware("Marca", "M1", []);
        FluentActions.Invoking(() => tv.TakePc("pc-novo", "c3d4", Admin, Now)).Should().Throw<InvalidOperationException>();

        tv.Park(null, Admin, Now.AddHours(1));

        tv.AgentSlug.Should().BeNull();
        tv.Should().BeEquivalentTo(
            new { ParkedOn = "pc-casa", NearbyId = "a1b2", OwnerId = (Guid?)Admin, Family = "samsung", DeviceHash = "hash", Brand = "Marca" });
        FluentActions.Invoking(() => tv.Park(null, Admin, Now)).Should().Throw<ArgumentException>();

        tv.TakePc("pc-casa", "a1b2", Admin, Now.AddHours(2));

        tv.Should().BeEquivalentTo(
            new { AgentSlug = "pc-casa", NearbyId = "a1b2", OwnerId = (Guid?)null, DeviceHash = "hash", Brand = "Marca", Model = "M1", Name = "Sala" });
        tv.ParkedOn.Should().BeNull();
    }

    [Fact]
    public void AnotherPcGivenToAWaitingTv_EndsTheWait()
    {
        var tv = ConfiguredTv.Create("Sala", "pc-casa", isDefault: false, Admin, Now);
        tv.Park("android", Admin, Now);

        tv.Rebind("pc-novo", null, Admin, Now).Should().BeTrue();

        tv.ParkedOn.Should().BeNull();
        tv.OwnerId.Should().BeNull();
    }

    [Theory]
    [InlineData(9, false)]
    [InlineData(10, true)]
    [InlineData(300, true)]
    [InlineData(3600, true)]
    [InlineData(3601, false)]
    public void TheTimeInUse_HasLimits(int seconds, bool valid) =>
        TvModuleOptions.IsValid(new TvModuleOptions { InUseSeconds = seconds }).Should().Be(valid);
}
