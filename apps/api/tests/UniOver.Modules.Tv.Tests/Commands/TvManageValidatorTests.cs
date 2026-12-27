using AwesomeAssertions;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Tvs;

namespace UniOver.Modules.Tv.Tests.Commands;

/// <summary>Refs #723: a validação dos pedidos de criar e atualizar uma TV agora vive em TvManageValidator.</summary>
public class TvManageValidatorTests
{
    [Fact]
    public void NoName_NoErrors_NoNormalizedName()
    {
        var errors = TvManageValidator.Validate("pc-sala", null, requireAgent: true, out var normalized);

        errors.Should().BeEmpty();
        normalized.Should().BeNull();
    }

    [Fact]
    public void NameWithSpaces_IsNormalized()
    {
        var errors = TvManageValidator.Validate("pc-sala", "  Ana   Paula  ", requireAgent: true, out var normalized);

        errors.Should().BeEmpty();
        normalized.Should().Be("Ana Paula");
    }

    [Fact]
    public void EmptyName_NoErrors_NoNormalizedName()
    {
        var errors = TvManageValidator.Validate("pc-sala", "", requireAgent: true, out var normalized);

        errors.Should().BeEmpty();
        normalized.Should().BeNull();
    }

    [Fact]
    public void NameTooLong_RefusedWithNameError()
    {
        var errors = TvManageValidator.Validate("pc-sala", new string('a', ConfiguredTv.NameMax + 1), requireAgent: true, out var _);

        errors.Should().ContainKey("name").WhoseValue.Should().ContainSingle();
    }

    [Fact]
    public void NameWithControlCharacter_RefusedWithNameError()
    {
        var errors = TvManageValidator.Validate("pc-sala", "Ana\tTv", requireAgent: true, out var _);

        errors.Should().ContainKey("name").WhoseValue.Should().ContainSingle();
    }

    [Fact]
    public void AgentRequiredButBlank_RefusedWithAgentError()
    {
        var errors = TvManageValidator.Validate(null, null, requireAgent: true, out var _);

        errors.Should().ContainKey("agentSlug").WhoseValue.Should().ContainSingle();
    }

    [Fact]
    public void AgentRequiredButBlankOrTooLong_RefusedWithAgentError()
    {
        var errors = TvManageValidator.Validate("   ", null, requireAgent: true, out var _);

        errors.Should().ContainKey("agentSlug").WhoseValue.Should().ContainSingle();

        errors = TvManageValidator.Validate(new string('p', ConfiguredTv.AgentSlugMax + 1), null, requireAgent: true, out var _);

        errors.Should().ContainKey("agentSlug").WhoseValue.Should().ContainSingle();
    }

    [Fact]
    public void AgentNotRequiredAndBlank_NoErrors()
    {
        var errors = TvManageValidator.Validate(null, null, requireAgent: false, out var normalized);

        errors.Should().BeEmpty();
        normalized.Should().BeNull();
    }

    [Fact]
    public void ImplausibleAgentRefused_EvenWhenNotRequired()
    {
        var errors = TvManageValidator.Validate("   ", null, requireAgent: false, out var _);

        errors.Should().ContainKey("agentSlug").WhoseValue.Should().ContainSingle();
    }

    [Fact]
    public void NoSettingRequested_DoesNotWantSettings()
    {
        TvManageValidator.WantsLightSettings(new UpdateTvRequest(null, null)).Should().BeFalse();
        TvManageValidator.WantsSettings(new UpdateTvRequest(null, null)).Should().BeFalse();
    }

    [Fact]
    public void FocusModeEnabled_WantsSettings()
    {
        TvManageValidator.WantsLightSettings(new UpdateTvRequest(null, null, FocusModeEnabled: true)).Should().BeTrue();
        TvManageValidator.WantsSettings(new UpdateTvRequest(null, null, FocusModeEnabled: true)).Should().BeTrue();
    }

    [Fact]
    public void ShortAnimationsEnabled_WantsSettings()
    {
        TvManageValidator.WantsLightSettings(new UpdateTvRequest(null, null, ShortAnimationsEnabled: true)).Should().BeTrue();
    }

    [Fact]
    public void RestrictedBackgroundPackages_WantsSettings()
    {
        TvManageValidator.WantsLightSettings(new UpdateTvRequest(null, null, RestrictedBackgroundPackages: ["com.exemplo.app"])).Should().BeTrue();
        TvManageValidator.WantsLightSettings(new UpdateTvRequest(null, null, RestrictedBackgroundPackages: [])).Should().BeFalse();
    }

    [Fact]
    public void FocusClosesBackground_WantsSettings()
    {
        TvManageValidator.WantsLightSettings(new UpdateTvRequest(null, null, FocusClosesBackground: true)).Should().BeTrue();
    }

    [Fact]
    public void FocusPackages_WantsSettings()
    {
        TvManageValidator.WantsLightSettings(new UpdateTvRequest(null, null, FocusPackages: ["com.exemplo.app"])).Should().BeTrue();
    }

    [Fact]
    public void BackgroundAppClosingOrAutoMaintenance_WantsSettingsWithoutLight()
    {
        TvManageValidator.WantsLightSettings(new UpdateTvRequest(null, null, AllowBackgroundAppClosing: true)).Should().BeFalse();
        TvManageValidator.WantsSettings(new UpdateTvRequest(null, null, AllowBackgroundAppClosing: true)).Should().BeTrue();

        TvManageValidator.WantsLightSettings(new UpdateTvRequest(null, null, AutoMaintenanceEnabled: false)).Should().BeFalse();
        TvManageValidator.WantsSettings(new UpdateTvRequest(null, null, AutoMaintenanceEnabled: false)).Should().BeTrue();
    }
}
