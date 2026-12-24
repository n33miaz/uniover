package br.uniover.app.wake;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;

import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.TvError;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class KnownPcsTest {

    private static final String MAC = "02:00:5E:10:20:30";

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final MemoryVault vault = new MemoryVault();
    private File file;

    @Before
    public void setUp() {
        file = new File(folder.getRoot(), "pcs");
    }

    private KnownPcs open() {
        return new KnownPcs(file, vault, 3);
    }

    @Test
    public void keepsTheLastAddressOfEachPcEncrypted() throws Exception {
        KnownPcs pcs = open();
        pcs.put("desk", "02:00:5E:10:20:31");
        pcs.put("desk", MAC);
        pcs.put("notebook", "02:00:5E:10:20:32");
        assertEquals(MAC, open().get("desk"));
        assertEquals("02:00:5E:10:20:32", open().get("notebook"));
        assertNull(open().get("studio"));
        String onDisk = new String(Files.readAllBytes(file.toPath()), StandardCharsets.ISO_8859_1);
        assertFalse(onDisk.contains(MAC));
        assertFalse(onDisk.contains("desk"));
    }

    @Test
    public void theSameAddressAgainWritesNothing() throws Exception {
        KnownPcs pcs = open();
        pcs.put("desk", MAC);
        byte[] before = Files.readAllBytes(file.toPath());
        pcs.put("desk", MAC);
        assertEquals(new String(before, StandardCharsets.ISO_8859_1), new String(Files.readAllBytes(file.toPath()), StandardCharsets.ISO_8859_1));
    }

    @Test
    public void theOldestLeavesWhenTheListIsFull() throws Exception {
        KnownPcs pcs = open();
        for (String id : new String[] { "a", "b", "c", "d" }) {
            pcs.put(id, MAC);
        }
        assertNull(open().get("a"));
        assertEquals(MAC, open().get("b"));
        assertEquals(MAC, open().get("d"));
    }

    @Test
    public void aFailureOfTheKeystoreIsAnErrorAndLosesNothing() throws Exception {
        open().put("desk", MAC);
        KnownPcs pcs = open();
        vault.failNext(1);
        assertEquals(TvError.FAILED, assertThrows(TvError.class, () -> pcs.get("desk")).code);
        assertEquals(MAC, pcs.get("desk"));
        vault.failNext(1);
        assertEquals(TvError.FAILED, assertThrows(TvError.class, () -> pcs.put("desk", "02:00:5E:10:20:33")).code);
        assertEquals(MAC, pcs.get("desk"));
    }
}
