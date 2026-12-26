package br.uniover.app.files;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

import android.content.ContentProvider;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.ProviderInfo;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.provider.MediaStore;
import android.system.ErrnoException;
import android.system.OsConstants;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Supplier;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;

/** Downloads, of Android 10 or later, played by a provider in memory. */
@RunWith(RobolectricTestRunner.class)
public class DownloadsStorageTest {

    private Context context;
    private Downloads downloads;
    private DownloadsStorage storage;

    @Before
    public void setUp() {
        context = RuntimeEnvironment.getApplication();
        ProviderInfo info = new ProviderInfo();
        info.authority = MediaStore.AUTHORITY;
        downloads = Robolectric.buildContentProvider(Downloads.class).create(info).get();
        storage = new DownloadsStorage(context);
    }

    @Test
    public void twoOfOneNameKeepTheirOwnBytes() throws Exception {
        PieceStorage.Entry first = storage.create("a.pdf", "application/pdf");
        PieceStorage.Entry second = storage.create("a.pdf", "application/pdf");
        first.write(new byte[] { 1 });
        second.write(new byte[] { 2 });
        first.publish();
        second.publish();

        List<Row> rows = downloads.all();
        assertEquals(2, rows.size());
        assertArrayEquals(new byte[] { 1 }, rows.get(0).bytes.toByteArray());
        assertArrayEquals(new byte[] { 2 }, rows.get(1).bytes.toByteArray());
        assertEquals(0, noted());
    }

    @Test
    public void removingOneLeavesTheWholeOneOfTheSameName() throws Exception {
        PieceStorage.Entry whole = storage.create("a.pdf", "application/pdf");
        whole.write(new byte[] { 1 });
        whole.publish();
        PieceStorage.Entry other = storage.create("a.pdf", "application/pdf");
        other.write(new byte[] { 2 });
        other.remove();

        assertArrayEquals(new byte[] { 1 }, downloads.only().bytes.toByteArray());
        assertEquals(0, noted());
    }

    @Test
    public void theNextOpeningRemovesOnlyTheUnfinishedOneOfAName() throws Exception {
        storage.create("a.pdf", "application/pdf").publish();
        storage.create("a.pdf", "application/pdf").write(new byte[] { 2 });

        new DownloadsStorage(context).removeLeftovers();

        assertEquals(0, downloads.only().values.getAsInteger(MediaStore.MediaColumns.IS_PENDING).intValue());
        assertEquals(0, noted());
    }

    @Test
    public void aPieceWrittenInPartOnAFullPhoneGoesAway() throws Exception {
        downloads.stream = () -> failingAfter(1, full("write", OsConstants.ENOSPC));
        PieceStorage.Entry entry = storage.create("a.pdf", "application/pdf");

        IOException failure = assertThrows(IOException.class, () -> entry.write(new byte[] { 1, 2 }));

        assertTrue(storage.isFull(failure));
        assertEquals(1, noted());
        entry.remove();
        assertEquals(0, downloads.rows.size());
        assertEquals(0, noted());
    }

    @Test
    public void aFullPhoneAtTheEndLeavesItHiddenUntilItIsRemoved() throws Exception {
        downloads.stream = () -> new ByteArrayOutputStream() {
            @Override
            public void close() throws IOException {
                throw full("close", OsConstants.EDQUOT);
            }
        };
        PieceStorage.Entry entry = storage.create("a.pdf", "application/pdf");

        IOException failure = assertThrows(IOException.class, entry::publish);

        assertTrue(storage.isFull(failure));
        assertEquals(1, downloads.only().values.getAsInteger(MediaStore.MediaColumns.IS_PENDING).intValue());
        assertEquals(1, noted());
        // Closing fails once more here, and the entry goes all the same.
        entry.remove();
        assertEquals(0, downloads.rows.size());
        assertEquals(0, noted());
    }

    @Test
    public void anotherFailureIsNotAFullPhone() throws Exception {
        downloads.stream = () -> failingAfter(0, new IOException("write"));
        PieceStorage.Entry entry = storage.create("a.pdf", "application/pdf");

        IOException failure = assertThrows(IOException.class, () -> entry.write(new byte[] { 1 }));

        assertFalse(storage.isFull(failure));
    }

    @Test
    public void anEntryWithoutAStreamThatCannotBeRemovedStaysNoted() {
        downloads.stream = () -> null;
        downloads.keepsEntries = true;
        assertThrows(IOException.class, () -> storage.create("a.pdf", "application/pdf"));
        assertEquals(1, downloads.rows.size());
        assertEquals(1, noted());

        downloads.keepsEntries = false;
        storage.removeLeftovers();
        assertEquals(0, downloads.rows.size());
        assertEquals(0, noted());
    }

    @Test
    public void anEntryThatAndroidDoesNotTellAboutStaysForLater() throws Exception {
        storage.create("a.pdf", "application/pdf");
        downloads.silent = true;
        storage.removeLeftovers();
        assertEquals(1, downloads.rows.size());
        assertEquals(1, noted());

        downloads.silent = false;
        storage.removeLeftovers();
        assertEquals(0, downloads.rows.size());
        assertEquals(0, noted());
    }

    /** How many entries the next opening would look at. */
    private int noted() {
        return context
            .getSharedPreferences(DownloadsStorage.PREFERENCES, Context.MODE_PRIVATE)
            .getStringSet(DownloadsStorage.PENDING, Set.of())
            .size();
    }

    private static IOException full(String call, int errno) {
        return new IOException(call, new ErrnoException(call, errno));
    }

    /** Takes the first bytes of a piece and then fails. */
    private static OutputStream failingAfter(int taken, IOException failure) {
        return new ByteArrayOutputStream() {
            @Override
            public void write(byte[] piece) throws IOException {
                write(piece, 0, taken);
                throw failure;
            }
        };
    }

    private static final class Row {

        final ContentValues values;
        final ByteArrayOutputStream bytes = new ByteArrayOutputStream();

        Row(ContentValues values) {
            this.values = new ContentValues(values);
        }
    }

    public static class Downloads extends ContentProvider {

        final Map<Long, Row> rows = new LinkedHashMap<>();
        private long last;
        boolean keepsEntries;
        boolean silent;
        /** What opening a new entry gives, when it is not the entry's own bytes. */
        Supplier<OutputStream> stream;

        List<Row> all() {
            return new ArrayList<>(rows.values());
        }

        Row only() {
            assertEquals(1, rows.size());
            return all().get(0);
        }

        @Override
        public boolean onCreate() {
            return true;
        }

        @Override
        public Uri insert(Uri uri, ContentValues values) {
            Row row = new Row(values);
            rows.put(++last, row);
            Uri file = ContentUris.withAppendedId(uri, last);
            shadowOf(getContext().getContentResolver()).registerOutputStreamSupplier(file, stream != null ? stream : () -> row.bytes);
            return file;
        }

        @Override
        public Cursor query(Uri uri, String[] columns, String where, String[] arguments, String order) {
            if (silent) {
                throw new SecurityException();
            }
            MatrixCursor cursor = new MatrixCursor(columns);
            Row row = rows.get(ContentUris.parseId(uri));
            if (row != null) {
                MatrixCursor.RowBuilder line = cursor.newRow();
                for (String column : columns) {
                    line.add(row.values.get(column));
                }
            }
            return cursor;
        }

        @Override
        public int update(Uri uri, ContentValues values, String where, String[] arguments) {
            Row row = rows.get(ContentUris.parseId(uri));
            if (row == null) {
                return 0;
            }
            row.values.putAll(values);
            return 1;
        }

        @Override
        public int delete(Uri uri, String where, String[] arguments) {
            if (keepsEntries) {
                throw new SecurityException();
            }
            return rows.remove(ContentUris.parseId(uri)) == null ? 0 : 1;
        }

        @Override
        public String getType(Uri uri) {
            return null;
        }
    }
}
