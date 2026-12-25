package br.uniover.app.files;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.UUID;
import java.util.function.Supplier;

/** Android 8 and 9: the app's own folder. A file is in a folder of its own until it is whole. */
public final class FolderStorage implements PieceStorage {

    /** Hands the whole file to the person, who keeps it elsewhere. */
    public interface Handover {
        void open(String name, String type, File file) throws IOException;
    }

    /** No saved file has this name: one that begins with a dot is refused. */
    static final String PARTIAL = ".partial";

    private final Supplier<File> folder;
    private final Handover handover;

    /** {@code folder} answers {@code null} while there is no storage. */
    public FolderStorage(Supplier<File> folder, Handover handover) {
        this.folder = folder;
        this.handover = handover;
    }

    @Override
    public long freeBytes() {
        File root = folder.get();
        return root == null ? 0 : root.getUsableSpace();
    }

    @Override
    public Entry create(String name, String type) throws IOException {
        File root = folder.get();
        if (root == null) {
            throw new IOException("no external storage");
        }
        File partials = new File(root, PARTIAL);
        if (!partials.isDirectory() && !partials.mkdirs()) {
            throw new IOException("no folder");
        }
        File partial = new File(partials, UUID.randomUUID().toString());
        return new Partial(partial, new FileOutputStream(partial), new File(root, name), type);
    }

    @Override
    public void removeLeftovers() {
        File root = folder.get();
        File[] partials = root == null ? null : new File(root, PARTIAL).listFiles();
        if (partials != null) {
            for (File partial : partials) {
                partial.delete();
            }
        }
    }

    @Override
    public boolean isFull(Exception failure) {
        return DiskFull.is(failure);
    }

    private final class Partial implements Entry {

        private final OutputStream out;
        private final File target;
        private final String type;
        /** Where the bytes are now. */
        private File file;

        Partial(File file, OutputStream out, File target, String type) {
            this.file = file;
            this.out = out;
            this.target = target;
            this.type = type;
        }

        @Override
        public void write(byte[] piece) throws IOException {
            out.write(piece);
        }

        @Override
        public void publish() throws IOException {
            out.close();
            if (!file.renameTo(target)) {
                throw new IOException("the file did not get its name");
            }
            file = target;
            handover.open(target.getName(), type, target);
        }

        @Override
        public void remove() {
            try {
                out.close();
            } catch (IOException e) {
                // It goes away anyway.
            }
            file.delete();
        }
    }
}
