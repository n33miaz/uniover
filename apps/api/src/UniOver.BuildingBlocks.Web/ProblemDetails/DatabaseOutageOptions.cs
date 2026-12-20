namespace UniOver.BuildingBlocks.Web;

/// <summary>
/// Resposta da API enquanto o banco está fora do ar: 503 com <c>Retry-After</c>, para o cliente distinguir queda de defeito
/// e tentar de novo depois. Quanto uma requisição espera o banco é <c>Database:ConnectionTimeoutSeconds</c>.
/// </summary>
public sealed class DatabaseOutageOptions
{
    public const string SectionName = "DatabaseOutage";

    public const int DefaultRetryAfterSeconds = 5;

    /// <summary>Valor do cabeçalho <c>Retry-After</c> da resposta 503, em segundos.</summary>
    public int RetryAfterSeconds { get; set; } = DefaultRetryAfterSeconds;
}
