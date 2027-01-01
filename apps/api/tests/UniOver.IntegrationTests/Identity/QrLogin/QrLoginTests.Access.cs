using System.Net;
using AwesomeAssertions;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Identity.QrLogin;

public sealed partial class QrLoginTests
{
    [Fact]
    public async Task InfoApproveAndDeny_WithoutASession_Return401_AndNothingChanges()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var (code, secret, _) = await StartAsync(app);

        (await InfoAsync(app, null, code)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await ApproveAsync(app, null, code)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await DenyAsync(app, null, code)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await ApproveAsync(app, "token.invalido.aqui", code)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        (await PollAsync(app, secret)).GetProperty("status").GetString().Should().Be("pending");
    }

    [Fact]
    public async Task Approve_WithoutTheClientHeader_IsRefused()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);
        var (code, secret, _) = await StartAsync(app);

        using var approve = await app.SendAsync(
            HttpMethod.Post, QrRoutes.Approve, new { code }, guest.Login.AccessToken, clientHeader: false);
        approve.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var start = await app.SendAsync(HttpMethod.Post, QrRoutes.Start, clientHeader: false);
        start.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var poll = await app.SendAsync(HttpMethod.Post, QrRoutes.Poll, new { secret }, clientHeader: false);
        poll.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("curto")]
    public async Task Approve_WithAMalformedCode_Returns400(string? code)
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);

        using var response = await ApproveAsync(app, guest.Login.AccessToken, code!);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Approve_WithAnUnknownCode_Returns410_LikeAnExpiredOne()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);
        var (_, _, _) = await StartAsync(app);

        using var response = await ApproveAsync(app, guest.Login.AccessToken, "AAAAAAAAAAAAAAAA");

        response.StatusCode.Should().Be(HttpStatusCode.Gone);
        (await InfoAsync(app, guest.Login.AccessToken, "AAAAAAAAAAAAAAAA")).StatusCode.Should().Be(HttpStatusCode.Gone);
    }

    [Fact]
    public async Task LoggedOutPhone_CannotApprove_EvenWithTheShortJwtStillValid()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);
        var (code, _, _) = await StartAsync(app);

        (await app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/logout", bearer: guest.Login.AccessToken)).Dispose();

        using var response = await ApproveAsync(app, guest.Login.AccessToken, code);
        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task LoggedOutPhone_CannotSeeOrDenyTheRequest_EvenWithTheShortJwtStillValid()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);
        var (code, secret, _) = await StartAsync(app);

        (await app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/logout", bearer: guest.Login.AccessToken)).Dispose();

        using var info = await InfoAsync(app, guest.Login.AccessToken, code);
        info.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        using var deny = await DenyAsync(app, guest.Login.AccessToken, code);
        deny.StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        // Nada mudou: o pedido segue aberto para quem tem a sessão viva.
        (await PollAsync(app, secret)).GetProperty("status").GetString().Should().Be("pending");
    }
}
