package br.uniover.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.content.Intent;
import android.net.Uri;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Collections;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

@RunWith(RobolectricTestRunner.class)
public class ShareRulesTest {

    private static final String SITE = "https://site.example";
    private static final String PAGE = SITE + "/videos/compartilhar";
    /** Gradle runs the tests in android/app. */
    private static final Path WEB = Paths.get("..", "..", "..", "web");

    @Test
    public void opensTheSharePageWithEncodedValues() {
        Intent share = share("a b&url=https://other.example#c+d é").putExtra(Intent.EXTRA_SUBJECT, "x=1&y");
        assertEquals(
            PAGE + "?title=x%3D1%26y&text=a%20b%26url%3Dhttps%3A%2F%2Fother.example%23c%2Bd%20%C3%A9",
            ShareRules.shareUrl(SITE, share)
        );
    }

    @Test
    public void sendsATextThatIsOnlyALinkAsTheLink() {
        assertEquals(
            PAGE + "?url=https%3A%2F%2Fvideo.example%2Fv%3Fid%3D1%26t%3D2",
            ShareRules.shareUrl(SITE, share(" https://video.example/v?id=1&t=2\n"))
        );
    }

    @Test
    public void readsTheTitleWhenThereIsNoSubject() {
        Intent share = share("text").putExtra(Intent.EXTRA_TITLE, "title");
        assertEquals(PAGE + "?title=title&text=text", ShareRules.shareUrl(SITE, share));
    }

    @Test
    public void cutsEachFieldAtTheLimit() {
        String text = repeat('a', ShareRules.MAX_FIELD_LENGTH);
        Intent share = share(text + "b").putExtra(Intent.EXTRA_SUBJECT, text + "c");
        Uri url = Uri.parse(ShareRules.shareUrl(SITE, share));
        assertEquals(text, url.getQueryParameter("text"));
        assertEquals(text, url.getQueryParameter("title"));
    }

    @Test
    public void doesNotCutASurrogatePairInHalf() {
        String text = repeat('a', ShareRules.MAX_FIELD_LENGTH - 1);
        Uri url = Uri.parse(ShareRules.shareUrl(SITE, share(text + "\uD83D\uDE00")));
        assertEquals(text, url.getQueryParameter("text"));
    }

    @Test
    public void refusesAnythingButAPlainTextShare() {
        for (String type : new String[] { null, "", "image/png", "text/html", "*/*" }) {
            assertNull(String.valueOf(type), ShareRules.shareUrl(SITE, share("text").setType(type)));
        }
        assertNull(ShareRules.shareUrl(SITE, null));
        assertNull(ShareRules.shareUrl(SITE, share("text").setAction(Intent.ACTION_VIEW)));
        assertNull(ShareRules.shareUrl(SITE, share("text").setAction(Intent.ACTION_SEND_MULTIPLE)));
    }

    @Test
    public void refusesAnEmptyShare() {
        assertNull(ShareRules.shareUrl(SITE, share(null)));
        assertNull(ShareRules.shareUrl(SITE, share(" \n").putExtra(Intent.EXTRA_SUBJECT, "")));
    }

    @Test
    public void ignoresOtherExtrasThatNameAnotherOrigin() {
        Intent share = share(null)
            .putExtra("url", "https://other.example/")
            .putExtra("siteOrigin", "https://other.example")
            .putExtra(Intent.EXTRA_STREAM, Uri.parse("https://other.example/file"));
        assertNull(ShareRules.shareUrl(SITE, share));
        assertEquals(PAGE + "?text=text", ShareRules.shareUrl(SITE, share.putExtra(Intent.EXTRA_TEXT, "text")));
    }

    @Test
    public void neverLeavesTheSiteOrigin() {
        String[] texts = { "https://other.example/", "//other.example", "@other.example", "../../x", "javascript:alert(1)" };
        for (String text : texts) {
            Uri url = Uri.parse(ShareRules.shareUrl(SITE, share(text)));
            assertEquals(text, "https", url.getScheme());
            assertEquals(text, "site.example", url.getAuthority());
            assertEquals(text, "/videos/compartilhar", url.getPath());
        }
    }

    @Test
    public void ignoresAShareReopenedFromTheRecentApps() {
        assertNull(ShareRules.shareUrl(SITE, share("text").addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)));
    }

    @Test
    public void matchesTheShareTargetOfTheWebManifest() throws Exception {
        JSONObject target = new JSONObject(read("public/manifest.webmanifest")).getJSONObject("share_target");
        assertEquals(target.getString("action"), ShareRules.SHARE_PATH);
        assertEquals("GET", target.getString("method"));
        JSONObject params = target.getJSONObject("params");
        assertEquals(params.getString("title"), ShareRules.TITLE_PARAM);
        assertEquals(params.getString("text"), ShareRules.TEXT_PARAM);
        assertEquals(params.getString("url"), ShareRules.URL_PARAM);
    }

    @Test
    public void matchesTheLimitOfTheWebSharePage() throws IOException {
        String limits = read("src/app/modules/videos/share-input-limits.ts");
        assertTrue(limits.contains("MAX_SHARE_PARAM_LENGTH = " + ShareRules.MAX_FIELD_LENGTH + ";"));
    }

    private static Intent share(String text) {
        return new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text);
    }

    private static String repeat(char c, int times) {
        return String.join("", Collections.nCopies(times, String.valueOf(c)));
    }

    private static String read(String path) throws IOException {
        return new String(Files.readAllBytes(WEB.resolve(path)), StandardCharsets.UTF_8);
    }
}
