package br.uniover.app.files;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** The app's own folder, of Android 8 and 9. */
public class FolderStorageTest {

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final List<File> handed = new ArrayList<>();
    private File root;
    private FolderStorage storage;

    @Before
    public void setUp() {
        root = folder.getRoot();
        storage = new FolderStorage(() -> root, (name, type, file) -> handed.add(file));
    }

    @Test
    public void theFileHasItsNameOnlyWhenItIsWhole() throws Exception {
        PieceStorage.Entry entry = storage.create("a.pdf", "application/pdf");
        entry.write(new byte[] { 1, 2 });
        assertEquals(0, saved());
        entry.write(new byte[] { 3 });
        entry.publish();

        File file = new File(root, "a.pdf");
        assertArrayEquals(new byte[] { 1, 2, 3 }, Files.readAllBytes(file.toPath()));
        assertEquals(List.of(file), handed);
        assertEquals(0, partials());
    }

    @Test
    public void aRemovedOneLeavesNothing() throws Exception {
        PieceStorage.Entry entry = storage.create("a.pdf", "application/pdf");
        entry.write(new byte[] { 1 });
        entry.remove();
        assertEquals(0, saved() + partials());
    }

    @Test
    public void oneThatCouldNotBeHandedOverLeavesNothing() throws Exception {
        storage = new FolderStorage(() -> root, (name, type, file) -> {
            throw new IOException();
        });
        PieceStorage.Entry entry = storage.create("a.pdf", "application/pdf");
        assertThrows(IOException.class, entry::publish);
        entry.remove();
        assertEquals(0, saved() + partials());
    }

    @Test
    public void theNextOpeningRemovesThePartialsAndKeepsTheFiles() throws Exception {
        storage.create("whole.pdf", "application/pdf").publish();
        storage.create("a.pdf", "application/pdf").write(new byte[] { 1 });
        assertEquals(1, partials());
        new FolderStorage(() -> root, (name, type, file) -> {}).removeLeftovers();
        assertEquals(0, partials());
        assertEquals(1, saved());
    }

    @Test
    public void withoutStorageItFails() {
        root = null;
        assertEquals(0, storage.freeBytes());
        storage.removeLeftovers();
        assertThrows(IOException.class, () -> storage.create("a", "text/plain"));
    }

    @Test
    public void withoutRoomForItsPartialsItFailsAndTouchesNothing() throws Exception {
        File taken = folder.newFile(FolderStorage.PARTIAL);
        assertThrows(IOException.class, () -> storage.create("a.pdf", "application/pdf"));
        assertArrayEquals(new File[] { taken }, root.listFiles());
    }

    @Test
    public void oneThatDoesNotGetItsNameIsNotHandedOverAndLeavesNoPartial() throws Exception {
        File kept = new File(folder.newFolder("a.pdf"), "kept");
        Files.write(kept.toPath(), new byte[] { 7 });
        PieceStorage.Entry entry = storage.create("a.pdf", "application/pdf");
        entry.write(new byte[] { 1 });
        assertThrows(IOException.class, entry::publish);
        entry.remove();

        assertEquals(List.of(), handed);
        assertEquals(0, partials());
        assertArrayEquals(new byte[] { 7 }, Files.readAllBytes(kept.toPath()));
    }

    private int saved() {
        return root.listFiles(File::isFile).length;
    }

    private int partials() {
        return new File(root, FolderStorage.PARTIAL).list().length;
    }
}
