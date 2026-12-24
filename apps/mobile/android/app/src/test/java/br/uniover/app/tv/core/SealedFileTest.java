package br.uniover.app.tv.core;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import javax.crypto.IllegalBlockSizeException;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class SealedFileTest {

    private static final byte[] PLAIN = "a list of TVs".getBytes(StandardCharsets.UTF_8);

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final KeystoreLikeVault vault = new KeystoreLikeVault();
    private File file;
    private File aside;
    private SealedFile sealed;

    @Before
    public void setUp() {
        file = new File(folder.getRoot(), "sealed");
        aside = new File(folder.getRoot(), "sealed.unreadable");
        sealed = new SealedFile(file, vault);
    }

    @After
    public void tearDown() {
        vault.close();
    }

    @Test
    public void setsAsideAFileWithoutIv() throws Exception {
        setsAsideAFileCutTo(0);
        setsAsideAFileCutTo(5);
    }

    @Test
    public void setsAsideAFileWithNothingAfterTheIv() throws Exception {
        setsAsideAFileCutTo(12);
    }

    @Test
    public void setsAsideAFileCutInsideTheTag() throws Exception {
        setsAsideAFileCutTo(20);
    }

    @Test
    public void setsAsideAFileOneByteShortOfTheTag() throws Exception {
        setsAsideAFileCutTo(27);
    }

    @Test
    public void opensTheShortestWholeFile() throws Exception {
        sealed.write(new byte[0]);
        assertArrayEquals(new byte[0], sealed.read());
    }

    @Test
    public void keepsTheFileWhenTheKeystoreFailsForAMoment() throws Exception {
        sealed.write(PLAIN);
        byte[] stored = Files.readAllBytes(file.toPath());
        vault.failNext();
        assertThrows(IllegalBlockSizeException.class, sealed::read);
        assertArrayEquals(stored, Files.readAllBytes(file.toPath()));
        assertFalse(aside.exists());
        assertArrayEquals(PLAIN, sealed.read());
    }

    @Test
    public void replacesAnExistingFile() throws Exception {
        sealed.write(PLAIN);
        byte[] later = "another list of TVs".getBytes(StandardCharsets.UTF_8);
        sealed.write(later);
        assertArrayEquals(later, sealed.read());
        assertFalse(new File(folder.getRoot(), "sealed.new").exists());
    }

    @Test
    public void setsAsideOverAnEarlierUnreadableFile() throws Exception {
        byte[] damaged = { 1, 2, 3 };
        Files.write(aside.toPath(), new byte[] { 9 });
        Files.write(file.toPath(), damaged);
        assertNull(sealed.read());
        assertFalse(file.exists());
        assertArrayEquals(damaged, Files.readAllBytes(aside.toPath()));
    }

    private void setsAsideAFileCutTo(int length) throws Exception {
        sealed.write(PLAIN);
        byte[] cut = Arrays.copyOf(Files.readAllBytes(file.toPath()), length);
        Files.write(file.toPath(), cut);
        assertNull(length + " bytes", sealed.read());
        assertFalse(file.exists());
        assertArrayEquals(cut, Files.readAllBytes(aside.toPath()));
        sealed.write(PLAIN);
        assertArrayEquals(PLAIN, sealed.read());
    }
}
