package br.uniover.app.tv.core;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Map;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class PairedTvsTest {

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final MemoryVault vault = new MemoryVault();

    private static PairedTv tv(String id) {
        return new PairedTv(id, "android", "Sala", "192.168.40.50", "02:00:5E:10:20:30", Map.of(PairedTv.CERTIFICATE, "ab12"));
    }

    @Test
    public void keepsTheTvsBetweenRunsAndForgetsOnRequest() throws Exception {
        File file = new File(folder.getRoot(), "tvs");
        new PairedTvs(file, vault).put(tv("a"));
        PairedTvs again = new PairedTvs(file, vault);
        assertEquals(tv("a"), again.get("a"));
        again.put(tv("b"));
        again.remove("a");
        assertNull(new PairedTvs(file, vault).get("a"));
        assertEquals(1, new PairedTvs(file, vault).all().size());
    }

    @Test
    public void writesNothingReadable() throws Exception {
        File file = new File(folder.getRoot(), "tvs");
        new PairedTvs(file, vault).put(tv("a"));
        String raw = new String(Files.readAllBytes(file.toPath()), StandardCharsets.ISO_8859_1);
        for (String part : new String[] { "192.168", "02:00", "Sala", "ab12", "android" }) {
            assertFalse(part, raw.contains(part));
        }
    }

    @Test
    public void startsEmptyWhenTheFileCannotBeOpened() throws Exception {
        File file = new File(folder.getRoot(), "tvs");
        new PairedTvs(file, vault).put(tv("a"));
        byte[] sealed = Files.readAllBytes(file.toPath());
        PairedTvs other = new PairedTvs(file, new MemoryVault());
        assertTrue(other.all().isEmpty());
        assertArrayEquals(sealed, Files.readAllBytes(new File(folder.getRoot(), "tvs.unreadable").toPath()));
        other.put(tv("c"));
        assertEquals(1, other.all().size());
    }

    @Test
    public void aTemporaryKeystoreFailureNeverReplacesTheList() throws Exception {
        File file = new File(folder.getRoot(), "tvs");
        new PairedTvs(file, vault).put(tv("a"));
        byte[] sealed = Files.readAllBytes(file.toPath());
        PairedTvs again = new PairedTvs(file, vault);
        vault.failNext(1);
        assertEquals(TvError.FAILED, assertThrows(TvError.class, () -> again.put(tv("b"))).code);
        vault.failNext(1);
        assertEquals(TvError.FAILED, assertThrows(TvError.class, again::all).code);
        assertArrayEquals(sealed, Files.readAllBytes(file.toPath()));
        assertArrayEquals(new String[] { "tvs" }, folder.getRoot().list());
        assertEquals(tv("a"), again.get("a"));
    }

    @Test
    public void aPairedTvNeverPrintsItsAddress() {
        assertEquals("PairedTv[android]", tv("a").toString());
    }
}
