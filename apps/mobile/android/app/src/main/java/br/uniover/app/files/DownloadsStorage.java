package br.uniover.app.files;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import androidx.annotation.RequiresApi;
import java.io.IOException;
import java.io.OutputStream;
import java.util.HashSet;
import java.util.Set;

/** Android 10 or later: an entry of Downloads, hidden from the other apps until it is whole. */
@RequiresApi(Build.VERSION_CODES.Q)
public final class DownloadsStorage implements PieceStorage {

    static final String PREFERENCES = "files";
    /** The addresses of the entries that are not whole, for the next opening. Never a name. */
    static final String PENDING = "pending";

    private final ContentResolver resolver;
    private final SharedPreferences preferences;

    public DownloadsStorage(Context context) {
        resolver = context.getContentResolver();
        preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
    }

    @Override
    public long freeBytes() {
        return Environment.getExternalStorageDirectory().getUsableSpace();
    }

    @Override
    public Entry create(String name, String type) throws IOException {
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, type);
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri file = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (file == null) {
            throw new IOException("no entry in Downloads");
        }
        remember(file);
        OutputStream out = null;
        try {
            out = resolver.openOutputStream(file);
        } finally {
            if (out == null) {
                remove(file);
            }
        }
        if (out == null) {
            throw new IOException("no stream for the entry");
        }
        return new Pending(file, out);
    }

    @Override
    public void removeLeftovers() {
        for (String address : pending()) {
            Uri file = Uri.parse(address);
            try {
                // The app may have been killed between the end of a save and the note about it: that file is the person's.
                if (isWhole(file)) {
                    forget(file);
                } else {
                    remove(file);
                }
            } catch (RuntimeException e) {
                // Android did not tell: the next opening asks again.
            }
        }
    }

    @Override
    public boolean isFull(Exception failure) {
        return DiskFull.is(failure);
    }

    private boolean isWhole(Uri file) {
        String[] columns = { MediaStore.MediaColumns.IS_PENDING };
        try (Cursor row = resolver.query(file, columns, null, null, null)) {
            return row != null && row.moveToFirst() && row.getInt(0) == 0;
        }
    }

    private void remove(Uri file) {
        try {
            resolver.delete(file, null, null);
            forget(file);
        } catch (RuntimeException e) {
            // Still noted: the next opening tries again.
        }
    }

    private Set<String> pending() {
        return new HashSet<>(preferences.getStringSet(PENDING, new HashSet<>()));
    }

    private void remember(Uri file) {
        Set<String> pending = pending();
        pending.add(file.toString());
        // At once: the app may be killed at any moment.
        preferences.edit().putStringSet(PENDING, pending).commit();
    }

    private void forget(Uri file) {
        Set<String> pending = pending();
        pending.remove(file.toString());
        preferences.edit().putStringSet(PENDING, pending).commit();
    }

    private final class Pending implements Entry {

        private final Uri file;
        private final OutputStream out;

        Pending(Uri file, OutputStream out) {
            this.file = file;
            this.out = out;
        }

        @Override
        public void write(byte[] piece) throws IOException {
            out.write(piece);
        }

        @Override
        public void publish() throws IOException {
            out.close();
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.IS_PENDING, 0);
            if (resolver.update(file, values, null, null) < 1 && !isWhole(file)) {
                throw new IOException("the entry is gone");
            }
            forget(file);
        }

        @Override
        public void remove() {
            try {
                out.close();
            } catch (IOException e) {
                // It goes away anyway.
            }
            DownloadsStorage.this.remove(file);
        }
    }
}
