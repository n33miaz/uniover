package br.uniover.app.tv.adb;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;

import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import java.io.ByteArrayInputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import org.junit.Test;

public class ReleaseApkTest {

    static final byte[] APK = { 'P', 'K', 3, 4, 'x' };
    static final String BASE = "https://example.org/releases/latest/download";
    private static final String FILE = BASE + "/uniover-launcher.apk";

    /** The files of the release, by address. */
    static final class FakeRelease implements ReleaseApk.Web {

        final Map<String, byte[]> files = new HashMap<>();
        String location;

        FakeRelease(byte[] apk) {
            files.put(FILE, apk);
            files.put(FILE + ".sha256", (ReleaseApk.sha256(apk) + "  uniover-launcher.apk\n").getBytes());
        }

        @Override
        public InputStream open(String address) throws IOException {
            if (!files.containsKey(address)) {
                throw new FileNotFoundException();
            }
            return new ByteArrayInputStream(files.get(address));
        }

        @Override
        public String location(String address) {
            return location;
        }
    }

    static final ReleaseApk.Details GOOD = new ReleaseApk.Details("br.uniover.launcher", 8_000, Set.of(ReleaseApk.SIGNER));

    private static ReleaseApk source(FakeRelease release, ReleaseApk.Details details) {
        return new ReleaseApk(BASE, release, content -> details, new TvLimits());
    }

    private static String code(FakeRelease release, ReleaseApk.Details details) {
        return assertThrows(TvError.class, () -> source(release, details).fetch()).code;
    }

    @Test
    public void theApkOfTheReleaseIsAccepted() throws Exception {
        LauncherApk apk = source(new FakeRelease(APK), GOOD).fetch();
        assertArrayEquals(APK, apk.content());
        assertEquals(8_000, apk.versionCode());
    }

    @Test
    public void onlyThePackageAndTheSignerOfTheProjectAreAccepted() {
        FakeRelease release = new FakeRelease(APK);
        String other = "0".repeat(64);
        assertEquals("apk_signer_mismatch", code(release, new ReleaseApk.Details("br.uniover.launcher", 8_000, Set.of(other))));
        assertEquals("apk_signer_mismatch", code(release, new ReleaseApk.Details("br.uniover.launcher", 8_000, Set.of())));
        assertEquals(
            "apk_signer_mismatch",
            code(release, new ReleaseApk.Details("br.uniover.launcher", 8_000, Set.of(ReleaseApk.SIGNER, other)))
        );
        assertEquals("apk_invalid", code(release, new ReleaseApk.Details("com.example.app", 8_000, Set.of(ReleaseApk.SIGNER))));
        assertEquals("apk_invalid", code(release, null));
    }

    @Test
    public void aFileThatIsNotTheOnePublishedIsRefused() {
        FakeRelease release = new FakeRelease(APK);
        release.files.put(FILE, new byte[] { 'P', 'K', 3, 4, 'y' });
        assertEquals("apk_hash_mismatch", code(release, GOOD));
        assertEquals("apk_invalid", code(new FakeRelease("text".getBytes()), GOOD));
        release.files.put(FILE + ".sha256", "nothing".getBytes());
        assertEquals("apk_download", code(release, GOOD));
        release.files.clear();
        assertEquals("apk_download", code(release, GOOD));
    }

    @Test
    public void aFileAboveTheLimitIsNotReadToTheEnd() {
        byte[] large = new byte[5 * 1024 * 1024 + 1];
        System.arraycopy(APK, 0, large, 0, APK.length);
        assertEquals("apk_invalid", code(new FakeRelease(large), GOOD));
    }

    @Test
    public void onlyAnAddressWithHttpsIsAccepted() {
        assertThrows(IllegalArgumentException.class, () -> new ReleaseApk("http://example.org", null, null, new TvLimits()));
    }

    @Test
    public void thePublishedVersionIsTheOneOfTheRedirect() {
        FakeRelease release = new FakeRelease(APK);
        ReleaseApk source = source(release, GOOD);
        assertNull(source.publishedVersion());
        release.location = "https://example.org/releases/download/v0.90.1/uniover-launcher.apk";
        assertEquals("0.90.1", source.publishedVersion());
        release.location = "https://example.org/releases/download/preview/uniover-launcher.apk";
        assertNull(source.publishedVersion());
    }
}
