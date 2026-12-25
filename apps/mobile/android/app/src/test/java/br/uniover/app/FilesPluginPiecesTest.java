package br.uniover.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

import android.content.ContentProvider;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.pm.PackageInfo;
import android.content.pm.ProviderInfo;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.database.sqlite.SQLiteFullException;
import android.net.Uri;
import android.os.Looper;
import android.provider.MediaStore;
import android.system.ErrnoException;
import android.system.OsConstants;
import android.util.Base64;
import androidx.webkit.WebViewFeature;
import br.uniover.app.files.PieceSaves;
import br.uniover.app.files.SaveError;
import br.uniover.app.tv.core.UniOverTvTest;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.shadows.ShadowLog;
import org.robolectric.shadows.ShadowToast;
import org.robolectric.shadows.ShadowWebView;

/** The page side is played by calls made straight to the plugin, and Downloads is in memory. */
@RunWith(RobolectricTestRunner.class)
@Config(
    instrumentedPackages = "androidx.webkit",
    shadows = {
        FilesPluginPiecesTest.FakeFeature.class,
        UniOverTvTest.FakeWebViewCompat.class,
        MainActivityPasskeysTest.FakeServiceWorkers.class
    }
)
public class FilesPluginPiecesTest {

    private static final String SECRET = "a name only the person knows.pdf";

    private static boolean originBound;

    private Downloads downloads;
    private ActivityController<MainActivity> controller;
    private Bridge bridge;
    private FilesPlugin plugin;

    @Before
    public void setUp() throws Exception {
        originBound = true;
        // Capacitor reads the WebView version while it starts.
        PackageInfo webView = new PackageInfo();
        webView.packageName = "com.google.android.webview";
        webView.versionName = "140.0.0.0";
        ShadowWebView.setCurrentWebViewPackage(webView);
        ProviderInfo info = new ProviderInfo();
        info.authority = MediaStore.AUTHORITY;
        downloads = Robolectric.buildContentProvider(Downloads.class).create(info).get();
        open();
    }

    private void open() throws Exception {
        controller = Robolectric.buildActivity(MainActivity.class).create().start().resume();
        bridge = controller.get().getBridge();
        assertNotNull(bridge.getPlugin("UniOverFiles"));
        plugin = (FilesPlugin) bridge.getPlugin("UniOverFiles").getInstance();
        waitForTheQueue();
    }

    @Test
    public void savesAnyTypeInDownloads() {
        String id = begin("a.pdf", "application/pdf", 3).value.getString("id");
        assertEquals("ok", append(id, 0, 1, 2).outcome);
        assertEquals("ok", append(id, 1, 3).outcome);
        assertEquals("hidden until it is whole", 1, downloads.only().values.get(MediaStore.MediaColumns.IS_PENDING));
        assertEquals("ok", finish(id).outcome);

        Row row = downloads.only();
        assertEquals(0, row.values.get(MediaStore.MediaColumns.IS_PENDING));
        assertEquals("a.pdf", row.values.get(MediaStore.MediaColumns.DISPLAY_NAME));
        assertEquals("application/pdf", row.values.get(MediaStore.MediaColumns.MIME_TYPE));
        assertArrayEquals(new byte[] { 1, 2, 3 }, row.bytes.toByteArray());
        shadowOf(Looper.getMainLooper()).idle();
        assertEquals("Arquivo salvo em Downloads.", ShadowToast.getTextOfLatestToast());
        assertNull("the app never opens what it saved", shadowOf(controller.get()).getNextStartedActivity());
    }

    @Test
    public void readsTheRequestByTheRulesOfTheApp() {
        assertEquals(SaveError.INVALID, begin("../a.pdf", "application/pdf", 1).outcome);
        assertEquals(SaveError.INVALID, begin("a.pdf", "application/pdf", 1.5).outcome);
        assertEquals(SaveError.INVALID, begin("a.pdf", "application/pdf", "1").outcome);
        assertEquals(SaveError.TOO_LARGE, begin("a.pdf", "application/pdf", PieceSaves.MAX_FILE_BYTES + 1).outcome);
        assertEquals(0, downloads.rows.size());
        begin("a.pdf", "not a type", 1);
        assertEquals("application/octet-stream", downloads.only().values.get(MediaStore.MediaColumns.MIME_TYPE));
    }

    @Test
    public void aCancelledSaveLeavesNothing() {
        String id = begin("a.pdf", "application/pdf", 3).value.getString("id");
        append(id, 0, 1);
        FakeCall call = new FakeCall("cancel", new JSObject().put("id", id));
        plugin.cancel(call);
        assertEquals("ok", call.outcome);
        assertEquals(0, downloads.rows.size());
    }

    @Test
    public void anotherPageEndsTheSave() throws Exception {
        begin("a.pdf", "application/pdf", 3);
        bridge.getWebViewClient().onPageStarted(bridge.getWebView(), bridge.getServerUrl(), null);
        waitForTheQueue();
        assertEquals(0, downloads.rows.size());
    }

    @Test
    public void aPageThatStopsSendingEndsTheSave() throws Exception {
        begin("a.pdf", "application/pdf", 3);
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(PieceSaves.IDLE_MS));
        waitForTheQueue();
        assertEquals(0, downloads.rows.size());
    }

    @Test
    public void theNextOpeningRemovesWhatAKilledAppLeft() throws Exception {
        begin("a.pdf", "application/pdf", 3);
        assertEquals(1, downloads.rows.size());
        // The first activity never ends: that is how a killed app looks to the next one.
        open();
        assertEquals(0, downloads.rows.size());
    }

    @Test
    public void theNextOpeningKeepsAFileThatWasAlreadyWhole() throws Exception {
        begin("a.pdf", "application/pdf", 3);
        // Killed right after Android showed the file, and before the app noted it.
        downloads.only().values.put(MediaStore.MediaColumns.IS_PENDING, 0);
        open();
        assertEquals(1, downloads.rows.size());
    }

    @Test
    public void saysThatThePhoneIsFull() {
        String id = begin("a.pdf", "application/pdf", 3).value.getString("id");
        downloads.only().bytes.failure = new IOException("write", new ErrnoException("write", OsConstants.ENOSPC));
        assertEquals(SaveError.FULL, append(id, 0, 1).outcome);
        assertEquals(0, downloads.rows.size());
    }

    @Test
    public void aLongNameReachesDownloadsWithItsExtension() {
        String name = "a".repeat(300) + ".pdf";
        begin(name, "application/pdf", 1);
        String saved = downloads.only().values.getAsString(MediaStore.MediaColumns.DISPLAY_NAME);
        assertEquals(FileRules.fittingName(name), saved);
        assertTrue(saved.length() < name.length() && saved.endsWith(".pdf"));
    }

    @Test
    public void saysThatThePhoneIsFullWhenDownloadsTakesNoEntry() {
        downloads.insertFailure = new SQLiteFullException();
        assertEquals(SaveError.FULL, begin("a.pdf", "application/pdf", 1).outcome);
    }

    @Test
    public void anEntryThatDownloadsDoesNotGiveIsAFailure() {
        downloads.refusesEntries = true;
        assertEquals(SaveError.FAILED, begin("a.pdf", "application/pdf", 1).outcome);
    }

    @Test
    public void anEntryWithoutAStreamIsRemoved() {
        downloads.stream = () -> null;
        assertEquals(SaveError.FAILED, begin("a.pdf", "application/pdf", 1).outcome);
        assertEquals(0, downloads.rows.size());

        downloads.stream = () -> {
            throw new SecurityException();
        };
        assertEquals(SaveError.FAILED, begin("a.pdf", "application/pdf", 1).outcome);
        assertEquals(0, downloads.rows.size());
    }

    @Test
    public void anEntryThatIsGoneAtTheEndIsAFailure() {
        String id = begin("a.pdf", "application/pdf", 0).value.getString("id");
        downloads.rows.clear();
        assertEquals(SaveError.FAILED, finish(id).outcome);
    }

    @Test
    public void anEntryThatCouldNotBeRemovedGoesAtTheNextOpening() throws Exception {
        String id = begin("a.pdf", "application/pdf", 3).value.getString("id");
        downloads.keepsEntries = true;
        plugin.cancel(new FakeCall("cancel", new JSObject().put("id", id)));
        waitForTheQueue();
        assertEquals(1, downloads.rows.size());

        downloads.keepsEntries = false;
        open();
        assertEquals(0, downloads.rows.size());
    }

    @Test
    public void refusesEveryMethodWhenAnyFrameCouldCall() {
        originBound = false;
        assertEquals(SaveError.ORIGIN, begin("a.pdf", "application/pdf", 1).outcome);
        assertEquals(SaveError.ORIGIN, append("id", 0, 1).outcome);
        assertEquals(SaveError.ORIGIN, finish("id").outcome);
        FakeCall cancel = new FakeCall("cancel", new JSObject().put("id", "id"));
        plugin.cancel(cancel);
        assertEquals(SaveError.ORIGIN, cancel.outcome);
        assertEquals(0, downloads.rows.size());
    }

    @Test
    public void logsNothingOfTheFile() {
        ShadowLog.clear();
        String id = begin(SECRET, "application/pdf", 1).value.getString("id");
        append(id, 0, 1);
        finish(id);
        append(id, 1, 1);
        for (ShadowLog.LogItem item : ShadowLog.getLogs()) {
            assertTrue(!String.valueOf(item.msg).contains(SECRET));
        }
    }

    // --- the page -----------------------------------------------------------------------------------

    private FakeCall begin(String name, String type, Object size) {
        JSObject data = new JSObject().put("name", name).put("mimeType", type);
        // As the bridge reads it from JSON: the smallest kind of number that holds it.
        data.put("size", size instanceof Long && (Long) size <= Integer.MAX_VALUE ? (Object) ((Long) size).intValue() : size);
        FakeCall call = new FakeCall("begin", data);
        plugin.begin(call);
        return call;
    }

    private FakeCall append(String id, int index, int... values) {
        byte[] bytes = new byte[values.length];
        for (int i = 0; i < values.length; i++) {
            bytes[i] = (byte) values[i];
        }
        String base64 = Base64.encodeToString(bytes, Base64.NO_WRAP);
        FakeCall call = new FakeCall("append", new JSObject().put("id", id).put("index", index).put("base64", base64));
        plugin.append(call);
        return call;
    }

    private FakeCall finish(String id) {
        FakeCall call = new FakeCall("finish", new JSObject().put("id", id));
        plugin.finish(call);
        return call;
    }

    /** What the plugin left for its own thread is done. */
    private void waitForTheQueue() throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        bridge.execute(done::countDown);
        assertTrue(done.await(60, TimeUnit.SECONDS));
    }

    private static class FakeCall extends PluginCall {

        String outcome = "no answer";
        JSObject value;

        FakeCall(String method, JSObject data) {
            super(null, "UniOverFiles", "1", method, data);
        }

        @Override
        public void resolve(JSObject data) {
            value = data;
            outcome = "ok";
        }

        @Override
        public void reject(String message, String code) {
            assertEquals(message, code);
            outcome = code;
        }
    }

    // --- the phone ----------------------------------------------------------------------------------

    private static class Bytes extends ByteArrayOutputStream {

        IOException failure;

        @Override
        public void write(byte[] piece) throws IOException {
            if (failure != null) {
                throw failure;
            }
            super.write(piece);
        }
    }

    private static class Row {

        final ContentValues values;
        final Bytes bytes = new Bytes();

        Row(ContentValues values) {
            this.values = new ContentValues(values);
        }
    }

    public static class Downloads extends ContentProvider {

        final Map<Long, Row> rows = new ConcurrentHashMap<>();
        private long last;
        RuntimeException insertFailure;
        boolean refusesEntries;
        boolean keepsEntries;
        /** What opening a new entry gives, when it is not the entry's own bytes. */
        Supplier<OutputStream> stream;

        Row only() {
            assertEquals(1, rows.size());
            return rows.values().iterator().next();
        }

        @Override
        public boolean onCreate() {
            return true;
        }

        @Override
        public Uri insert(Uri uri, ContentValues values) {
            if (insertFailure != null) {
                throw insertFailure;
            }
            if (refusesEntries) {
                return null;
            }
            Row row = new Row(values);
            rows.put(++last, row);
            Uri file = ContentUris.withAppendedId(uri, last);
            shadowOf(getContext().getContentResolver()).registerOutputStreamSupplier(file, stream != null ? stream : () -> row.bytes);
            return file;
        }

        @Override
        public Cursor query(Uri uri, String[] columns, String where, String[] arguments, String order) {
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

    @Implements(WebViewFeature.class)
    public static class FakeFeature {

        @Implementation
        protected static boolean isFeatureSupported(String feature) {
            return WebViewFeature.WEB_MESSAGE_LISTENER.equals(feature) && originBound;
        }
    }
}
