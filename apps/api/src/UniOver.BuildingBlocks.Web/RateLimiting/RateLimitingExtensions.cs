using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Security.Claims;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace UniOver.BuildingBlocks.Web;

/// <summary>Nomes das políticas; os módulos aplicam com <c>.RequireRateLimiting(RateLimitPolicies.Login)</c>.</summary>
public static class RateLimitPolicies
{
    public const string Login = "login";
    public const string Refresh = "refresh";
    public const string Pairing = "pairing";

    /// <summary>A página de conectar com a conta aberta: por conta, para a espera dela não gastar a cota do agente da mesma casa.</summary>
    public const string Connect = "connect";

    /// <summary>
    /// Conferência do token pelo agente já pareado (<c>GET /devices/agents/{agentId}/token</c>): balde próprio, para dez PCs
    /// conferindo o token no mesmo minuto não gastarem a cota do pareamento (o PC novo levaria 429) nem o contrário. Por IP e
    /// mais largo que o pareamento, pois vários PCs atrás do mesmo NAT conferem ao ligar; o token errado já tem o teto próprio do módulo.
    /// </summary>
    public const string AgentToken = "agent-token";

    public const string Commands = "commands";

    /// <summary>Aceite de convite de convidado: balde próprio, para não dividir o do login (5 por minuto).</summary>
    public const string GuestInvite = "guest-invite";

    /// <summary>Looking at and accepting a household invite: its own bucket per address, against guessing the token.</summary>
    public const string HouseholdInvite = "household-invite";

    /// <summary>Mudanças do próprio perfil (o nome): por conta, para não dividir o balde do login nem o dos comandos.</summary>
    public const string Profile = "profile";

    /// <summary>Abrir um pedido de entrada pelo QR (anônimo, grava no banco): poucos por minuto e por IP.</summary>
    public const string QrStart = "qr-start";

    /// <summary>A consulta do computador ao pedido (anônima, a cada poucos segundos durante 2 min): balde próprio e mais largo.</summary>
    public const string QrPoll = "qr-poll";

    /// <summary>O que o celular faz com o pedido (ver, confirmar, recusar): por conta, e a senha de reconfirmação conta no bloqueio.</summary>
    public const string QrDecide = "qr-decide";

    /// <summary>Manutenção remota de um agente (ver o registro, atualizar, reiniciar): por conta, baixa, pois cada pedido vai ao PC de alguém.</summary>
    public const string Maintenance = "maintenance";

    /// <summary>Prontidão pública (<c>/health/ready</c>): anônima e a única rota pública que pode acordar o banco, então por IP e baixa.</summary>
    public const string HealthReady = "health-ready";

    /// <summary>Retrato de capacidade do sistema (só o dono): por conta e baixa, pois mede o banco, e o app abre a tela poucas vezes.</summary>
    public const string Capacity = "capacity";

    /// <summary>Ordens dos Atalhos do iPhone (rota anônima, a credencial é a chave do atalho): por IP, para cortar tentativa em massa de chave.</summary>
    public const string Siri = "siri";

    /// <summary>
    /// Movimento do mouse do controle do PC: o app manda até uns 31 pedidos por segundo (vários em voo ao mesmo tempo, um a cada 32 ms, somando o
    /// que o dedo andou enquanto o limite de voo está cheio), mais o sinal de vida. O teto de 6000 por minuto (100 por segundo)
    /// dá folga para dois aparelhos da mesma conta e retentativas; o balde é largo e por conta. É o único com teto assim.
    /// </summary>
    public const string PcPointer = "pc-pointer";

    /// <summary>
    /// Cliques, teclas, texto e mídia do controle do PC: o volume segurado repete a cada 190 ms (uns 316 por minuto, acima dos
    /// 300 dos comandos comuns) e teclas repetidas somam mais. O teto de 600 (10 por segundo, o que um dedo faz) cobre isso com
    /// folga e continua baixo perto do movimento do mouse; por conta.
    /// </summary>
    public const string PcInput = "pc-input";

    /// <summary>
    /// Soltar um modificador que o app segurou (<c>/pc/key/release</c>): balde próprio, para a soltura não esperar o dos apertos
    /// (um 429 deixaria a tecla presa até o agente soltar sozinho). Só solta, então o teto é por conta e curto.
    /// </summary>
    public const string PcKeyRelease = "pc-key-release";

    /// <summary>Canal direto do controle do PC (oferta, candidato, fechamento): poucos por minuto e por conta, pois cada oferta acorda uma negociação no PC.</summary>
    public const string PcRtc = "pc-rtc";

    /// <summary>
    /// Pedidos de controle dos arquivos do PC (listar, mudar, começar e cancelar): por conta. Navegar pelas pastas faz um por toque, e cada
    /// arquivo de um envio com muitos faz um; os bytes não passam pela API.
    /// </summary>
    public const string PcFiles = "pc-files";

    /// <summary>Energia e favoritos do PC (bloquear, suspender, desligar, abrir programa): por conta e baixo, pois cada pedido age no PC de alguém.</summary>
    public const string PcPower = "pc-power";

    /// <summary>Waking a PC through another one: per account and per hour (ADR 0027), since each request makes someone's PC send a packet.</summary>
    public const string PcWake = "pc-wake";

    /// <summary>
    /// Baliza de partida do agente (anônima, grava uma linha no banco): por IP. O teto cobre uma partida (umas cinco etapas) mais a fila
    /// em disco que o agente descarrega depois, e dois PCs atrás do mesmo IP; o limite por agente fica no módulo.
    /// </summary>
    public const string Beacon = "beacon";

    /// <summary>
    /// Telemetria de erros do app (autenticada, grava linhas no banco): por conta e baixa. O app junta tudo num envio só a cada poucos
    /// segundos e já se limita sozinho, então 12 por minuto sobra; o teto por hora da API inteira fica no módulo.
    /// </summary>
    public const string ClientEvents = "client-events";

    /// <summary>
    /// Bilhete do fluxo de eventos (<c>/identity/auth/stream-ticket</c>): por conta e em balde próprio, para as reconexões não gastarem o
    /// dos comandos. O app pede um a cada reconexão; com mais telas abertas do que a API aceita por conta, a mais antiga é fechada e volta
    /// em até meio segundo (uns 120 pedidos por minuto para cada tela a mais). O teto de 600 cobre isso com folga.
    /// </summary>
    public const string StreamTicket = "stream-ticket";

    internal static readonly string[] All = [Login, Refresh, Pairing, Connect, AgentToken, Commands, GuestInvite, HouseholdInvite, Profile, QrStart, QrPoll, QrDecide, Maintenance, HealthReady, Capacity, Siri, PcPointer, PcInput, PcKeyRelease, PcPower, PcWake, PcRtc, PcFiles, Beacon, ClientEvents, StreamTicket];
}

/// <summary>Uma política configurável em <c>RateLimiting:&lt;política&gt;</c>.</summary>
public sealed class RateLimitPolicyOptions
{
    public int Permitted { get; set; }

    public int WindowSeconds { get; set; } = 60;

    /// <summary><c>ip</c> ou <c>user</c> (claim <c>sub</c>, com o IP como reserva).</summary>
    public string Partition { get; set; } = "ip";
}

/// <summary>Como o endereço do cliente vira a chave das políticas por IP, em <c>RateLimiting:Ipv6PrefixLength</c>.</summary>
public sealed class RateLimitAddressOptions
{
    /// <summary>Quantos bits do IPv6 identificam a rede: todos os endereços do mesmo prefixo dividem o limite.</summary>
    public int Ipv6PrefixLength { get; set; } = 64;
}

public static class RateLimitingExtensions
{
    // Padrões ajustáveis por configuração. Comandos é alto de propósito: segurar "volume +" no PWA repete
    // a tecla umas 4 vezes por segundo (no PC, volume e teclas têm o balde próprio PcInput).
    private static readonly Dictionary<string, RateLimitPolicyOptions> Defaults = new(StringComparer.Ordinal)
    {
        [RateLimitPolicies.Login] = new() { Permitted = 5, WindowSeconds = 60, Partition = "ip" },
        [RateLimitPolicies.Refresh] = new() { Permitted = 20, WindowSeconds = 60, Partition = "ip" },
        [RateLimitPolicies.Pairing] = new() { Permitted = 10, WindowSeconds = 60, Partition = "ip" },
        [RateLimitPolicies.Connect] = new() { Permitted = 40, WindowSeconds = 60, Partition = "user" },
        [RateLimitPolicies.AgentToken] = new() { Permitted = 60, WindowSeconds = 60, Partition = "ip" },
        [RateLimitPolicies.Commands] = new() { Permitted = 300, WindowSeconds = 60, Partition = "user" },
        [RateLimitPolicies.GuestInvite] = new() { Permitted = 10, WindowSeconds = 60, Partition = "ip" },
        [RateLimitPolicies.HouseholdInvite] = new() { Permitted = 10, WindowSeconds = 60, Partition = "ip" },
        [RateLimitPolicies.Profile] = new() { Permitted = 10, WindowSeconds = 60, Partition = "user" },
        [RateLimitPolicies.QrStart] = new() { Permitted = 10, WindowSeconds = 60, Partition = "ip" },
        [RateLimitPolicies.QrPoll] = new() { Permitted = 90, WindowSeconds = 60, Partition = "ip" },
        [RateLimitPolicies.QrDecide] = new() { Permitted = 20, WindowSeconds = 60, Partition = "user" },
        [RateLimitPolicies.Maintenance] = new() { Permitted = 12, WindowSeconds = 60, Partition = "user" },
        [RateLimitPolicies.HealthReady] = new() { Permitted = 12, WindowSeconds = 60, Partition = "ip" },
        [RateLimitPolicies.Capacity] = new() { Permitted = 6, WindowSeconds = 60, Partition = "user" },
        [RateLimitPolicies.Siri] = new() { Permitted = 30, WindowSeconds = 60, Partition = "ip" },
        [RateLimitPolicies.PcPointer] = new() { Permitted = 6000, WindowSeconds = 60, Partition = "user" },
        [RateLimitPolicies.PcInput] = new() { Permitted = 600, WindowSeconds = 60, Partition = "user" },
        [RateLimitPolicies.PcKeyRelease] = new() { Permitted = 120, WindowSeconds = 60, Partition = "user" },
        [RateLimitPolicies.PcPower] = new() { Permitted = 20, WindowSeconds = 60, Partition = "user" },
        [RateLimitPolicies.PcWake] = new() { Permitted = 10, WindowSeconds = 3600, Partition = "user" },
        [RateLimitPolicies.PcRtc] = new() { Permitted = 20, WindowSeconds = 60, Partition = "user" },
        [RateLimitPolicies.PcFiles] = new() { Permitted = 120, WindowSeconds = 60, Partition = "user" },
        [RateLimitPolicies.Beacon] = new() { Permitted = 30, WindowSeconds = 60, Partition = "ip" },
        [RateLimitPolicies.ClientEvents] = new() { Permitted = 12, WindowSeconds = 60, Partition = "user" },
        [RateLimitPolicies.StreamTicket] = new() { Permitted = 600, WindowSeconds = 60, Partition = "user" },
    };

    /// <summary>
    /// Limites nativos por política. Os contadores vivem no processo e zeram quando o serviço dorme ou é
    /// reimplantado; por isso o bloqueio progressivo de login é persistido em banco, não aqui.
    /// </summary>
    public static IServiceCollection AddUniOverRateLimiting(this IServiceCollection services, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(configuration);

        // Uma seção por política, lida depois da montagem do host para valer também para overrides de teste.
        foreach (var name in RateLimitPolicies.All)
        {
            services.AddOptions<RateLimitPolicyOptions>(name)
                .Configure(o =>
                {
                    var d = Defaults[name];
                    o.Permitted = d.Permitted;
                    o.WindowSeconds = d.WindowSeconds;
                    o.Partition = d.Partition;
                })
                .Bind(configuration.GetSection($"RateLimiting:{name}"));
        }

        services.AddOptions<RateLimitAddressOptions>()
            .Bind(configuration.GetSection("RateLimiting"))
            .Validate(o => o.Ipv6PrefixLength is >= 1 and <= 128, "RateLimiting:Ipv6PrefixLength vai de 1 a 128.")
            .ValidateOnStart();

        services.AddRateLimiter();
        services.AddOptions<RateLimiterOptions>().Configure<IOptionsMonitor<RateLimitPolicyOptions>, IOptions<RateLimitAddressOptions>>((limiter, monitor, address) =>
        {
            var ipv6PrefixLength = address.Value.Ipv6PrefixLength;
            limiter.RejectionStatusCode = StatusCodes.Status429TooManyRequests;

            foreach (var name in RateLimitPolicies.All)
            {
                var policy = monitor.Get(name);
                var byUser = string.Equals(policy.Partition, "user", StringComparison.OrdinalIgnoreCase);
                limiter.AddPolicy(name, context => RateLimitPartition.GetFixedWindowLimiter(
                    PartitionKey(context, byUser, ipv6PrefixLength),
                    _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = policy.Permitted,
                        Window = TimeSpan.FromSeconds(policy.WindowSeconds),
                        QueueLimit = 0,
                        AutoReplenishment = true,
                    }));
            }

            limiter.OnRejected = WriteRejectedAsync;
        });
        return services;
    }

    public static IApplicationBuilder UseUniOverRateLimiting(this IApplicationBuilder app)
    {
        ArgumentNullException.ThrowIfNull(app);
        return app.UseRateLimiter();
    }

    private static string PartitionKey(HttpContext context, bool byUser, int ipv6PrefixLength)
    {
        if (byUser && context.User.FindFirstValue("sub") is { Length: > 0 } sub)
        {
            return "user:" + sub;
        }

        return "ip:" + AddressKey(context.Connection.RemoteIpAddress, ipv6PrefixLength);
    }

    /// <summary>IPv4 inteiro (também quando vem mapeado em IPv6); no IPv6, só o prefixo da rede.</summary>
    private static string AddressKey(IPAddress? address, int ipv6PrefixLength)
    {
        if (address is null)
        {
            return "unknown";
        }

        if (address.IsIPv4MappedToIPv6)
        {
            return address.MapToIPv4().ToString();
        }

        if (address.AddressFamily != AddressFamily.InterNetworkV6)
        {
            return address.ToString();
        }

        var bytes = address.GetAddressBytes();
        for (var i = 0; i < bytes.Length; i++)
        {
            var kept = Math.Clamp(ipv6PrefixLength - (i * 8), 0, 8);
            bytes[i] &= (byte)(0xFF << (8 - kept));
        }

        return $"{new IPAddress(bytes)}/{ipv6PrefixLength}";
    }

    private static async ValueTask WriteRejectedAsync(OnRejectedContext context, CancellationToken cancellationToken)
    {
        var http = context.HttpContext;
        http.Response.StatusCode = StatusCodes.Status429TooManyRequests;

        if (context.Lease.TryGetMetadata(MetadataName.RetryAfter, out var retryAfter))
        {
            http.Response.Headers.RetryAfter = Math.Max(1, (int)Math.Ceiling(retryAfter.TotalSeconds))
                .ToString(CultureInfo.InvariantCulture);
        }
        else
        {
            http.Response.Headers.RetryAfter = "60";
        }

        var problems = http.RequestServices.GetRequiredService<IProblemDetailsService>();
        await problems.TryWriteAsync(new ProblemDetailsContext
        {
            HttpContext = http,
            ProblemDetails = new ProblemDetails
            {
                Status = StatusCodes.Status429TooManyRequests,
                Title = "Muitas requisições. Tente de novo em instantes.",
                Type = ProblemDetailsExtensions.TypeBase + ProblemDetailsExtensions.RateLimited,
            },
        });
    }
}
