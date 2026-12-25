package br.uniover.app.files;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.SystemClock;
import android.provider.MediaStore;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Arrays;
import java.util.Base64;
import java.util.UUID;
import org.junit.After;
import org.junit.Assume;
import org.junit.Test;

/** A file saved in pieces, in the real Downloads; on Android 8 and 9, in the folder of the app. */
public class PieceSavesDeviceTest {

    private static final int PIECE = PieceSaves.MAX_PIECE_BYTES;
    /** 30 MB and a last piece that is not whole. */
    private static final int SIZE = 30 * PIECE + 7;

    private final Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
    private final ContentResolver resolver = context.getContentResolver();
    private final String name = UUID.randomUUID() + ".pdf";
    private File handed;

    @After
    public void clean() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            resolver.delete(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                MediaStore.MediaColumns.DISPLAY_NAME + " = ?",
                new String[] { name }
            );
        } else if (handed != null) {
            handed.delete();
        }
    }

    @Test
    public void savesThirtyMegabytesInPieces() throws Exception {
        PieceSaves saves = new PieceSaves(storage(), SystemClock::uptimeMillis);
        String id = saves.begin(name, "application/pdf", SIZE);
        for (int index = 0; index * PIECE < SIZE; index++) {
            saves.append(id, index, Base64.getEncoder().encodeToString(piece(index)));
        }
        saves.finish(id);

        try (InputStream saved = open()) {
            for (int index = 0; index * PIECE < SIZE; index++) {
                byte[] expected = piece(index);
                assertTrue("piece " + index, Arrays.equals(expected, read(saved, expected.length)));
            }
            assertEquals("nothing after the end", -1, saved.read());
        }
    }

    @Test
    public void theNextOpeningRemovesAnUnfinishedOne() throws Exception {
        Assume.assumeTrue(Build.VERSION.SDK_INT >= Build.VERSION_CODES.R);
        PieceSaves saves = new PieceSaves(storage(), SystemClock::uptimeMillis);
        String id = saves.begin(name, "application/pdf", SIZE);
        saves.append(id, 0, Base64.getEncoder().encodeToString(piece(0)));
        assertEquals(1, unfinished());

        new PieceSaves(storage(), SystemClock::uptimeMillis).removeLeftovers();
        assertEquals(0, unfinished());
        saves.cancel(id);
    }

    private PieceStorage storage() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            return new DownloadsStorage(context);
        }
        return new FolderStorage(
            () -> context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS),
            (fileName, type, file) -> handed = file
        );
    }

    /** What is in the phone under the name of the test. */
    private InputStream open() throws IOException {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            assertEquals(name, handed.getName());
            return new FileInputStream(handed);
        }
        String[] columns = { MediaStore.MediaColumns._ID };
        String where = MediaStore.MediaColumns.DISPLAY_NAME + " = ?";
        Uri downloads = MediaStore.Downloads.EXTERNAL_CONTENT_URI;
        try (Cursor rows = resolver.query(downloads, columns, where, new String[] { name }, null)) {
            assertEquals("files in Downloads", 1, rows.getCount());
            assertTrue(rows.moveToFirst());
            return resolver.openInputStream(ContentUris.withAppendedId(downloads, rows.getLong(0)));
        }
    }

    /** The entries of the app that Downloads hides from the others. */
    private int unfinished() {
        Bundle query = new Bundle();
        query.putInt(MediaStore.QUERY_ARG_MATCH_PENDING, MediaStore.MATCH_ONLY);
        String[] columns = { MediaStore.MediaColumns._ID };
        try (Cursor rows = resolver.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, columns, query, null)) {
            return rows.getCount();
        }
    }

    /** Every byte depends on its place. */
    private static byte[] piece(int index) {
        byte[] bytes = new byte[Math.min(PIECE, SIZE - index * PIECE)];
        for (int i = 0; i < bytes.length; i++) {
            bytes[i] = (byte) (i * 7 + (i >> 12) + index);
        }
        return bytes;
    }

    private static byte[] read(InputStream in, int length) throws IOException {
        byte[] bytes = new byte[length];
        int at = 0;
        while (at < length) {
            int count = in.read(bytes, at, length - at);
            if (count < 0) {
                return Arrays.copyOf(bytes, at);
            }
            at += count;
        }
        return bytes;
    }
}
