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
import java.util.List;
import java.util.Map;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** The encrypted files of the app, with the key in the Android Keystore of the device. */
public class KeystoreVaultDeviceTest {

    private static final byte[] PLAIN = "a list of TVs".getBytes(StandardCharsets.UTF_8);
    private static final PairedTv TV = new PairedTv("tv", "roku", "TV de Teste", "127.0.0.1", null, Map.of("key", "value"));

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private File file;

    @Before
    public void setUp() {
        file = new File(folder.getRoot(), "sealed");
    }

    @Test
    public void aNewInstanceReadsWhatAnotherWrote() throws Exception {
        new SealedFile(file, new KeystoreVault()).write(PLAIN);
        String stored = new String(Files.readAllBytes(file.toPath()), StandardCharsets.ISO_8859_1);
        assertFalse(stored.contains("a list of TVs"));
        assertArrayEquals(PLAIN, new SealedFile(file, new KeystoreVault()).read());
    }

    /** The real keystore has to report a damaged file as one that never opens, and not as a failure that may pass. */
    @Test
    public void aDamagedFileIsSetAsideAndCountsAsNone() throws Exception {
        for (int at : new int[] { 0, 12, -1 }) {
            new SealedFile(file, new KeystoreVault()).write(PLAIN);
            byte[] bytes = Files.readAllBytes(file.toPath());
            bytes[at < 0 ? bytes.length - 1 : at] ^= 1;
            Files.write(file.toPath(), bytes);
            assertNull("byte " + at, new SealedFile(file, new KeystoreVault()).read());
            assertFalse(file.exists());
            assertTrue(new File(file.getPath() + ".unreadable").exists());
        }
    }

    @Test
    public void aFileCutShortIsSetAsideToo() throws Exception {
        for (int length : new int[] { 0, 5, 12, 20 }) {
            new SealedFile(file, new KeystoreVault()).write(PLAIN);
            Files.write(file.toPath(), java.util.Arrays.copyOf(Files.readAllBytes(file.toPath()), length));
            assertNull(length + " bytes", new SealedFile(file, new KeystoreVault()).read());
        }
    }

    @Test
    public void thePairedTvsComeBackAndADamagedListStartsAgain() throws Exception {
        new PairedTvs(file, new KeystoreVault()).put(TV);
        assertEquals(List.of(TV), new PairedTvs(file, new KeystoreVault()).all());
        byte[] bytes = Files.readAllBytes(file.toPath());
        bytes[bytes.length - 1] ^= 1;
        Files.write(file.toPath(), bytes);
        assertTrue(new PairedTvs(file, new KeystoreVault()).all().isEmpty());
        new PairedTvs(file, new KeystoreVault()).put(TV);
        assertEquals(List.of(TV), new PairedTvs(file, new KeystoreVault()).all());
    }

    @Test
    public void aListWithWrongContentGivesTheCodedError() throws Exception {
        new SealedFile(file, new KeystoreVault()).write(PLAIN);
        TvError error = assertThrows(TvError.class, () -> new PairedTvs(file, new KeystoreVault()).all());
        assertEquals(TvError.FAILED, error.code);
        assertTrue(file.exists());
    }
}
