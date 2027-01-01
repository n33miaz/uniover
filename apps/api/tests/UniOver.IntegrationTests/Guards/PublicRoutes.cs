namespace UniOver.IntegrationTests.Guards;

/// <summary>Uma rota anônima de propósito: método, padrão exato (como o roteador o escreve) e o porquê.</summary>
/// <param name="Method"><c>GET</c>, <c>POST</c>... ou <c>*</c> quando a rota não restringe método.</param>
/// <param name="Pattern">Texto do padrão da rota, igual ao <c>RoutePattern.RawText</c>.</param>
/// <param name="Reason">Por que esta rota precisa ser pública.</param>
internal sealed record PublicRoute(string Method, string Pattern, string Reason);

/// <summary>
/// A lista das únicas rotas que podem responder sem autenticação. Rota pública é exceção explícita: quem cria uma
/// precisa acrescentar a linha aqui (e o teste de varredura falha até alguém decidir, de propósito).
/// Este arquivo é somente de acréscimo: nunca se remove uma linha para fazer um teste passar.
/// </summary>
internal static class PublicRoutes
{
    public static IReadOnlyList<PublicRoute> All { get; } =
    [
        // Monitor externo chama a cada poucos minutos, sem credencial; não toca no banco.
        new("*", "/health/live", "sonda de vida usada pelo monitor externo"),
        new("GET", "/health/version", "versão pública conferida pela esteira após o deploy"),

        // Consulta o banco (resultado guardado por 30 s) e devolve só 200 ou 503; limite por IP próprio. Para diagnóstico, não para monitor.
        new("*", "/health/ready", "prontidão: confirma que o banco responde, só o status"),

        // Só existe em Development; documenta a API para quem desenvolve.
        new("*", "/openapi/{documentName}.json", "documento OpenAPI, mapeado apenas em Development"),

        // Descrição mínima do módulo (nome e versão), sem dado do usuário.
        new("GET", "/api/v1/identity/info", "informação pública do módulo de conta"),
        new("GET", "/api/v1/tv/info", "informação pública do módulo de TV"),
        new("GET", "/api/v1/devices/info", "informação pública do módulo de aparelhos"),

        // O agente que pede pareamento ainda não tem credencial; o limite por IP e o teto de pareamentos abertos protegem a rota.
        new("POST", "/api/v1/devices/pairing/start", "agente pede um código de pareamento: ainda não existe token"),

        // A credencial desta consulta é o deviceCode (segredo de 32 bytes que só o agente conhece).
        new("POST", "/api/v1/devices/pairing/claim", "agente gasta o bilhete da página com a conta aberta: valem o deviceCode e o bilhete, juntos"),

        new("POST", "/api/v1/devices/pairing/poll", "agente consulta o pareamento com o deviceCode para recolher o token"),

        // O PC que não consegue partir ainda não tem (ou não consegue ler) o token. Corpo de até 512 bytes, sempre 204 (não revela se o slug
        // existe), limite por IP próprio e por agente; grava uma linha por PC e nunca mexe em "conectado".
        new("POST", "/api/v1/devices/agents/{slug}/beacon", "baliza de partida do agente: ainda não há conexão nem token usável"),

        // Quem faz login ainda não tem credencial; o limite por IP e o bloqueio por conta protegem a rota.
        new("POST", "/api/v1/identity/auth/login", "entrada por senha: ainda não existe sessão"),

        // Recuperação por e-mail: a disponibilidade informa só se a opção está ligada; solicitar e concluir dispensam sessão.
        new("GET", "/api/v1/identity/auth/password/recovery/availability", "disponibilidade da recuperação por e-mail, sem dados de conta"),
        new("POST", "/api/v1/identity/auth/password/recovery", "solicitação de recuperação com resposta neutra"),
        new("POST", "/api/v1/identity/auth/password/reset", "troca da senha autenticada pelo código de uso único"),

        // O refresh se autentica pelo cookie HttpOnly próprio, não pelo JWT de acesso (que já expirou).
        new("POST", "/api/v1/identity/auth/refresh", "renovação por cookie de refresh rotativo"),

        // O desafio da recuperação também se autentica pelo cookie de refresh: nunca gira nem revela segredo, só emite um nonce de uso único.
        new("POST", "/api/v1/identity/auth/refresh/challenge", "desafio de uso único para recuperar um refresh cuja resposta se perdeu"),
        new("POST", "/api/v1/identity/auth/refresh/device/challenge", "desafio de uso único para a chave do aparelho"),
        new("POST", "/api/v1/identity/auth/refresh/device", "renovação autenticada pela assinatura da chave do aparelho"),

        // Quem recebeu o link do dono ainda não tem conta nem sessão. A credencial é o segredo do convite (32 bytes aleatórios,
        // uso único, validade curta, só o hash no banco), no corpo e nunca na URL; o limite por IP é próprio (balde separado do login).
        new("POST", "/api/v1/identity/guest-invites/preview", "the page of the invite asks whether the link still works before the form: no session exists yet"),
        new("POST", "/api/v1/identity/guest-invites/accept", "convidado aceita o convite do dono e define a própria senha: ainda não existe sessão"),

        // O mesmo para o link de uma família, com o limite por IP dos convites da família: a conta nasce só com o que precisa para usar o próprio PC e a própria TV.
        new("POST", "/api/v1/identity/household/invites/accept-new", "quem recebeu o link de uma família cria a própria conta: ainda não existe sessão"),

        // Entrada pelo QR: o computador que mostra o QR ainda não tem sessão. `start` só cria um pedido (limite por IP baixo, teto de
        // pedidos abertos); `poll` se autentica pelo segredo de consulta (32 bytes aleatórios, só o hash no banco, no corpo), que só
        // o navegador que pediu conhece. O poll só mostra a conta aprovada; a sessão sai uma única vez, em `confirm`, depois que o celular
        // logado aprova.
        new("POST", "/api/v1/identity/auth/qr/start", "computador pede um QR de entrada: ainda não existe sessão"),
        new("POST", "/api/v1/identity/auth/qr/poll", "computador consulta o QR com o segredo de consulta (aprovado, só vê a conta)"),
        new("POST", "/api/v1/identity/auth/qr/confirm", "computador confirma a conta mostrada e recebe a sessão com o segredo de consulta"),

        // O app Atalhos do iPhone (e a Siri) não tem sessão. A credencial é a chave do atalho, no cabeçalho X-Atalho-Token (32 bytes
        // aleatórios, só o hash no banco), que vale para uma TV e só para as ações escolhidas na criação; o limite por IP é próprio.
        new("POST", "/api/v1/shortcuts/tv", "ordem de um atalho do iPhone à TV, autenticada pela chave do atalho"),

        // O PWA é público: o navegador precisa do HTML antes de qualquer login.
        new("GET", "/", "página inicial do PWA"),
        new("GET", "/index.html", "página inicial do PWA pelo nome do arquivo"),
        new("GET", "{*path:nonfile}", "navegação do PWA (rotas do Angular caem no index.html)"),
        new("HEAD", "{*path:nonfile}", "navegação do PWA (rotas do Angular caem no index.html)"),

        // Rotas desconhecidas dessas áreas respondem 404 (e não o HTML do PWA); o 404 não revela nada.
        new("*", "/api/{**path}", "404 limpo para rota de API inexistente"),
        new("*", "/health/{**path}", "404 limpo para rota de saúde inexistente"),
        new("*", "/openapi/{**path}", "404 limpo para rota de OpenAPI inexistente"),

        // Só enquanto o acesso antes da entrada está desligado, como aqui; ligado, estas rotas exigem credencial.
        new("POST", "/api/v1/devices/agents/prelogon-credential", "404 fixo do modo desligado"),
        new("POST", "/api/v1/devices/agents/{id:guid}/prelogon/sessions", "404 fixo do modo desligado"),
        new("POST", "/api/v1/devices/agents/{id:guid}/prelogon/sessions/{sessionId:guid}/approval", "404 fixo do modo desligado"),
    ];

    /// <summary>
    /// Verdadeiro se o padrão está na lista para todos os métodos que a rota atende. Uma rota sem restrição de
    /// método só é coberta por uma linha <c>*</c>: assim um POST anônimo escondido atrás de um GET listado falha.
    /// </summary>
    public static bool Covers(string pattern, IReadOnlyList<string> methods)
    {
        ArgumentNullException.ThrowIfNull(pattern);
        ArgumentNullException.ThrowIfNull(methods);

        var lines = All.Where(r => string.Equals(r.Pattern, pattern, StringComparison.Ordinal)).ToList();
        if (lines.Count == 0)
        {
            return false;
        }

        if (lines.Any(r => r.Method == "*"))
        {
            return true;
        }

        return methods.Count > 0
            && methods.All(m => lines.Any(r => string.Equals(r.Method, m, StringComparison.OrdinalIgnoreCase)));
    }
}
