package br.uniover.app.phone;

import android.util.Base64;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * The copies that other apps read during a share, in the cache of the app. The app that receives one may read it after the
 * sheet closes, so a copy that was handed over stays for a while; one the person gave up on goes at once.
 */
final class SharedFiles {

    static final long KEEP_MS = 60 * 60 * 1_000L;

    private final File root;

    SharedFiles(File cache) {
        root = new File(cache, "shared");
    }

    /** One folder per share, and one per file in it, so that two files may have the same name. */
    File newFolder() throws IOException {
        File folder = new File(root, UUID.randomUUID().toString());
        if (!folder.mkdirs()) {
            throw new IOException("no folder");
        }
        return folder;
    }

    List<File> write(File folder, List<ShareRequest.Item> items) throws IOException {
        List<File> files = new ArrayList<>();
        for (int i = 0; i < items.size(); i++) {
            ShareRequest.Item item = items.get(i);
            File own = new File(folder, String.valueOf(i));
            if (!own.mkdir()) {
                throw new IOException("no folder");
            }
            File file = new File(own, item.name);
            try (OutputStream out = new FileOutputStream(file)) {
                out.write(Base64.decode(item.base64, Base64.DEFAULT));
            }
            files.add(file);
        }
        return files;
    }

    void removeOld(long now) {
        File[] folders = root.listFiles();
        if (folders == null) {
            return;
        }
        for (File folder : folders) {
            if (now - folder.lastModified() > KEEP_MS) {
                remove(folder);
            }
        }
    }

    static void remove(File file) {
        if (file == null) {
            return;
        }
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) {
                remove(child);
            }
        }
        file.delete();
    }
}
