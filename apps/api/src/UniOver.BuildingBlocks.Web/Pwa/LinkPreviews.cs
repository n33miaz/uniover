using System.Text;
using System.Text.Encodings.Web;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;

namespace UniOver.BuildingBlocks.Web;

/// <summary>
/// O que um link do site mostra numa conversa: título, frase e imagem. Tudo sai desta tabela fixa e da configuração, nunca
/// do pedido (caminho, consulta ou host): um convite não diz de quem é nem carrega o código.
/// </summary>
internal sealed partial class LinkPreviews(IWebHostEnvironment environment, IConfiguration configuration)
{
    /// <summary>O endereço público do app, o mesmo dos links que a API manda por e-mail.</summary>
    private const string PublicAddressKey = "Modules:Identity:RecoveryEmail:AppBaseUrl";
    private const string PicturesFolder = "previews";

    private sealed record Preview(string Route, string Title, string Description, string Picture);

    private static readonly Preview Home =
        new("/", "UniOver", "TV, PC, treino e compras de casa em um lugar só.", "home");

    // A primeira que cobre o caminho vence: as rotas de dentro vêm antes da rota do módulo.
    private static readonly Preview[] Table =
    [
        new("/tv/convite", "Alguém compartilhou uma TV com você", "Abra para aceitar a TV no UniOver.", "tv"),
        new("/tv", "TV no UniOver", "Ligar, volume, canais e apps.", "tv"),
        new("/pc/convite", "Alguém compartilhou um PC com você", "Abra para aceitar o PC no UniOver.", "pc"),
        new("/pc", "PC no UniOver", "Controle do computador pelo celular.", "pc"),
        new("/treino", "Treino no UniOver", "Fichas, séries e progresso.", "treino"),
        new("/compras/convite", "Convite para as Compras", "Abra para entrar na lista de compras.", "compras"),
        new("/compras", "Compras no UniOver", "Lista da casa e mercado.", "compras"),
        new("/videos", "Vídeos no UniOver", "Links salvos para ver depois.", "videos"),
        new("/instalar", "Instale o UniOver", "Como instalar o app em cada aparelho.", "home"),
        new("/conectar", "Conecte o Seu PC", "Instale o programa e use o computador pelo celular.", "pc"),
        new("/convite", "Convite para o UniOver", "Crie a conta e entre em seguida.", "home"),
        new("/entrar", "Entrar no UniOver", "Entre com a sua conta.", "home"),
    ];

    private static readonly Dictionary<string, string> PictureTexts = new(StringComparer.Ordinal)
    {
        ["home"] = "Símbolo do UniOver",
        ["tv"] = "Controle remoto e o nome TV",
        ["pc"] = "Computador e o nome PC",
        ["treino"] = "Haltere e o nome Treino",
        ["compras"] = "Sacola e o nome Compras",
        ["videos"] = "Tela de vídeo e o nome Vídeos",
    };

    private readonly Lazy<Dictionary<string, string>> _pictures = new(() => LoadPictures(environment));
    private readonly string? _origin = PublicOrigin(configuration[PublicAddressKey]);

    /// <summary>As tags do caminho; rota desconhecida leva as da Início.</summary>
    public string TagsFor(PathString path)
    {
        var preview = Array.Find(Table, p => path.StartsWithSegments(p.Route, StringComparison.OrdinalIgnoreCase)) ?? Home;
        var tags = new StringBuilder();
        Add(tags, "name", "description", preview.Description);
        Add(tags, "property", "og:title", preview.Title);
        Add(tags, "property", "og:description", preview.Description);
        Add(tags, "property", "og:type", "website");
        Add(tags, "property", "og:site_name", "UniOver");
        Add(tags, "property", "og:locale", "pt_BR");
        Add(tags, "name", "twitter:card", "summary_large_image");
        if (_origin is null)
        {
            return tags.ToString();
        }

        Add(tags, "property", "og:url", _origin + preview.Route);
        if (_pictures.Value.TryGetValue(preview.Picture, out var file))
        {
            Add(tags, "property", "og:image", $"{_origin}/{PicturesFolder}/{file}");
            Add(tags, "property", "og:image:width", "1200");
            Add(tags, "property", "og:image:height", "630");
            Add(tags, "property", "og:image:alt", PictureTexts[preview.Picture]);
        }

        return tags.ToString();
    }

    private static void Add(StringBuilder tags, string attribute, string name, string content) =>
        tags.Append("<meta ").Append(attribute).Append("=\"").Append(name).Append("\" content=\"")
            .Append(HtmlEncoder.Default.Encode(content)).Append("\">");

    /// <summary>Só a origem de um endereço https: caminho, consulta e credencial escritos ali não vão para a página.</summary>
    private static string? PublicOrigin(string? address) =>
        Uri.TryCreate(address, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps
            ? "https://" + uri.Authority
            : null;

    /// <summary>O arquivo atual de cada imagem: <c>scripts/link-previews.mjs</c> grava o hash do conteúdo no nome.</summary>
    private static Dictionary<string, string> LoadPictures(IWebHostEnvironment environment)
    {
        var pictures = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var file in environment.WebRootFileProvider.GetDirectoryContents(PicturesFolder))
        {
            if (PictureName().Match(file.Name) is { Success: true } match)
            {
                pictures[match.Groups["key"].Value] = file.Name;
            }
        }

        return pictures;
    }

    [GeneratedRegex(@"^(?<key>[a-z]+)-[0-9a-f]{10}\.PNG$", RegexOptions.CultureInvariant)]
    private static partial Regex PictureName();
}
