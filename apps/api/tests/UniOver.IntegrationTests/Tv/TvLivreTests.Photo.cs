using System.Net;
using System.Security.Cryptography;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;

namespace UniOver.IntegrationTests.Tv;

public sealed partial class TvLivreTests
{
    /// <summary>Corpo sem tamanho anunciado (transferência em pedaços): o teto precisa valer mesmo assim.</summary>
    private sealed class UnknownLengthContent(byte[] data) : HttpContent
    {
        protected override Task SerializeToStreamAsync(Stream stream, System.Net.TransportContext? context) =>
            stream.WriteAsync(data, Ct).AsTask();

        protected override bool TryComputeLength(out long length)
        {
            length = -1;
            return false;
        }
    }

    // ---- a foto ----

    [Fact]
    public async Task Photo_IsSaved_ReturnedWithItsEtag_AndRemoved()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var photo = Jpeg(70_000);

        using (var put = await PutPhotoAsync(app, photo))
        {
            put.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        using (var get = await app.GetAsync($"{Base}/photo"))
        {
            get.StatusCode.Should().Be(HttpStatusCode.OK);
            get.Content.Headers.ContentType!.MediaType.Should().Be("image/jpeg");
            (await get.Content.ReadAsByteArrayAsync(Ct)).Should().Equal(photo);
            get.Headers.ETag!.Tag.Should().Be($"\"{Convert.ToHexStringLower(SHA256.HashData(photo))}\"");
            get.Headers.CacheControl!.NoStore.Should().BeTrue("a API inteira responde com no-store");
        }

        using (var view = await app.GetAsync(Base))
        {
            (await TvApp.JsonAsync(view)).GetProperty("hasPhoto").GetBoolean().Should().BeTrue();
        }

        using (var delete = await app.SendAsync(HttpMethod.Delete, $"{Base}/photo"))
        {
            delete.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        using (var gone = await app.GetAsync($"{Base}/photo"))
        {
            gone.StatusCode.Should().Be(HttpStatusCode.NotFound);
        }

        using var after = await app.GetAsync(Base);
        (await TvApp.JsonAsync(after)).GetProperty("hasPhoto").GetBoolean().Should().BeFalse();
        using var again = await app.SendAsync(HttpMethod.Delete, $"{Base}/photo");
        again.StatusCode.Should().Be(HttpStatusCode.NoContent, "apagar o que não existe também é 204");
    }

    [Fact]
    public async Task Photo_WithoutOne_Returns404()
    {
        await using var app = await TvApp.StartAsync(postgres);

        using var response = await app.GetAsync($"{Base}/photo");

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Photo_AtTheLimitOf400KiB_IsAccepted_AndOneByteMoreIs413()
    {
        await using var app = await TvApp.StartAsync(postgres);

        using (var atLimit = await PutPhotoAsync(app, Jpeg(400 * 1024)))
        {
            atLimit.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        using var over = await PutPhotoAsync(app, Jpeg((400 * 1024) + 1));

        over.StatusCode.Should().Be(HttpStatusCode.RequestEntityTooLarge);
        (await TvApp.JsonAsync(over)).GetProperty("type").GetString().Should().EndWith("/tv-livre-photo-too-large");
        await using var db = app.Db();
        (await db.TvLivre.SingleAsync(Ct)).PhotoData!.Length.Should().Be(400 * 1024, "a foto maior não trocou a guardada");
    }

    [Fact]
    public async Task Photo_WithoutAnAnnouncedLength_IsStillCappedWhileReading()
    {
        await using var app = await TvApp.StartAsync(postgres);

        using var over = await PutPhotoAsync(app, [], content: new UnknownLengthContent(Jpeg((400 * 1024) + 5000)));
        using var fine = await PutPhotoAsync(app, [], content: new UnknownLengthContent(Jpeg(1000)));

        over.StatusCode.Should().Be(HttpStatusCode.RequestEntityTooLarge);
        fine.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    [Fact]
    public async Task Photo_ThatIsNotAJpeg_Returns415_AndSavesNothing()
    {
        await using var app = await TvApp.StartAsync(postgres);
        byte[] png = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3];

        using var pngBody = await PutPhotoAsync(app, png);
        using var wrongType = await PutPhotoAsync(app, Jpeg(1000), contentType: "image/png");
        using var empty = await PutPhotoAsync(app, []);

        pngBody.StatusCode.Should().Be(HttpStatusCode.UnsupportedMediaType, "o corpo não começa com FF D8 FF");
        wrongType.StatusCode.Should().Be(HttpStatusCode.UnsupportedMediaType, "o tipo declarado não é image/jpeg");
        empty.StatusCode.Should().Be(HttpStatusCode.UnsupportedMediaType);
        await using var db = app.Db();
        (await db.TvLivre.CountAsync(e => e.PhotoData != null, Ct)).Should().Be(0);
    }

    [Fact]
    public async Task Photo_ThatIsTruncated_HasNoFrame_OrIsNoiseBehindTheMagicBytes_Returns415_AndSavesNothing()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var whole = TvJpeg.Build(640, 360, 3000);
        var head = TvJpeg.Head(640, 360);
        var noise = new byte[3000];
        new Random(3).NextBytes(noise);
        noise[0] = 0xFF;
        noise[1] = 0xD8;
        noise[2] = 0xFF;
        (string Name, byte[] Data)[] cases =
        [
            ("sem o fim (EOI)", whole[..^2]),
            ("cortado no meio", whole[..1500]),
            ("sem quadro (SOF)", [.. head[..2], .. head[15..], 0x11, 0xFF, 0xD9]),
            ("ruído atrás dos bytes mágicos", noise),
            ("sobra depois do EOI", [.. whole, 0x00]),
        ];

        foreach (var (name, data) in cases)
        {
            using var response = await PutPhotoAsync(app, data);

            response.StatusCode.Should().Be(HttpStatusCode.UnsupportedMediaType, name);
        }

        await using var db = app.Db();
        (await db.TvLivre.CountAsync(e => e.PhotoData != null, Ct)).Should().Be(0);
    }

    [Fact]
    public async Task Photo_WithDimensionsOutsideOneTo4096_Returns400_AndTheLimitsThemselvesPass()
    {
        await using var app = await TvApp.StartAsync(postgres);

        foreach (var (width, height) in new[] { (5000, 100), (100, 4097), (0, 10), (10, 0) })
        {
            using var response = await PutPhotoAsync(app, TvJpeg.Build(width, height, 2000));

            response.StatusCode.Should().Be(HttpStatusCode.BadRequest, $"{width}x{height}");
            (await TvApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/tv-livre-photo-dimensions");
        }

        await using (var db = app.Db())
        {
            (await db.TvLivre.CountAsync(e => e.PhotoData != null, Ct)).Should().Be(0);
        }

        using var biggest = await PutPhotoAsync(app, TvJpeg.Build(4096, 4096, 2000));
        using var smallest = await PutPhotoAsync(app, TvJpeg.Build(1, 1));

        biggest.StatusCode.Should().Be(HttpStatusCode.NoContent);
        smallest.StatusCode.Should().Be(HttpStatusCode.NoContent, "o menor JPEG válido possível");
    }
}
