using System.Buffers.Text;
using System.Diagnostics.CodeAnalysis;
using System.Text.RegularExpressions;

namespace UniOver.Modules.Identity;

/// <summary>
/// Dados da parte confiável do WebAuthn (<c>Modules:Identity:Passkeys</c>). <see cref="RpId"/> e
/// <see cref="Origins"/> vêm do ambiente: a passkey fica presa ao domínio, e trocar de domínio exige recadastrar.
/// </summary>
public sealed partial class PasskeyOptions
{
    public const string SectionName = "Modules:Identity:Passkeys";

    /// <summary>Host completo do app (ex.: <c>uniover.onrender.com</c>), nunca só o sufixo público.</summary>
    public string? RpId { get; set; }

    /// <summary>Origens aceitas no <c>clientDataJSON</c> (ex.: <c>https://uniover.onrender.com</c>).</summary>
    public string[] Origins { get; set; } = [];

    /// <summary>
    /// SHA-256 dos certificados que assinam o app Android oficial, no formato do <c>assetlinks.json</c> (hexadecimal
    /// com dois-pontos). Dentro do app, o Android informa como origem o certificado, e não o endereço do site. O padrão
    /// fica no <c>appsettings.json</c>; vazio, só valem as <see cref="Origins"/>.
    /// </summary>
    public string[] AndroidCertSha256 { get; set; } = [];

    /// <summary>Nome mostrado pelo sistema ao cadastrar a passkey.</summary>
    public string ServerName { get; set; } = "UniOver";

    /// <summary>Origem que o Android informa para o app assinado com o certificado; falso se o valor não for um SHA-256.</summary>
    internal static bool TryGetAndroidOrigin(string fingerprint, [NotNullWhen(true)] out string? origin)
    {
        ArgumentNullException.ThrowIfNull(fingerprint);

        origin = CertificateSha256().IsMatch(fingerprint)
            ? "android:apk-key-hash:" + Base64Url.EncodeToString(Convert.FromHexString(fingerprint.Replace(":", string.Empty, StringComparison.Ordinal)))
            : null;
        return origin is not null;
    }

    [GeneratedRegex(@"\A(?:[0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}\z", RegexOptions.CultureInvariant)]
    private static partial Regex CertificateSha256();
}

/// <summary>Quanto tempo uma confirmação vale (<c>Modules:Identity:StepUp</c>).</summary>
public sealed class StepUpOptions
{
    public const string SectionName = "Modules:Identity:StepUp";

    /// <summary>Minutos de validade da confirmação de uma ação; curto de propósito: não é a sessão.</summary>
    public int Minutes { get; set; } = 5;

    public TimeSpan Validity => TimeSpan.FromMinutes(Minutes);

    internal static bool IsValid(StepUpOptions o) => o.Minutes is >= 1 and <= 60;
}
