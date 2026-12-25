package br.uniover.app;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.util.Base64;
import android.widget.Toast;
import androidx.annotation.RequiresApi;
import androidx.core.content.FileProvider;
import androidx.webkit.WebViewFeature;
import br.uniover.app.files.DownloadsStorage;
import br.uniover.app.files.FolderStorage;
import br.uniover.app.files.PieceSaves;
import br.uniover.app.files.PieceStorage;
import br.uniover.app.files.SaveError;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;

/**
 * Saves a file the site built in memory: a WebView does nothing with a blob download. From Android 10 it goes to
 * Downloads; before that, writing there needs a storage permission, so it goes to the app's own folder and the share
 * sheet lets the person keep it elsewhere. {@code save} takes a small file at once; {@code begin}, {@code append},
 * {@code finish} and {@code cancel} take a file of any type in pieces, and refuse with a code of {@link SaveError}.
 */
@CapacitorPlugin(name = "UniOverFiles")
public class FilesPlugin extends Plugin {

    private static final Set<String> ALLOWED_TYPES = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList("application/json", "text/csv", "image/jpeg", "image/png", "image/webp"))
    );

    private static final String SAVED = "Arquivo salvo em Downloads.";
    private static final String FAILED = "Não foi possível salvar o arquivo.";

    private final Handler main = new Handler(Looper.getMainLooper());
    private PieceSaves pieces;
    private final Runnable dropIdle = () -> execute(() -> pieces.dropIdle());

    @Override
    public void load() {
        PieceStorage storage = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
            ? new DownloadsStorage(getContext())
            : new FolderStorage(() -> getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), this::share);
        pieces = new PieceSaves(storage, SystemClock::uptimeMillis);
        execute(pieces::removeLeftovers);
    }

    // --- in pieces ----------------------------------------------------------------------------------

    /** {@code name}, {@code mimeType} and the exact {@code size} in bytes. Answers the {@code id} of the save. */
    @PluginMethod
    public void begin(PluginCall call) {
        inPieces(call, () -> {
            String name = FileRules.fittingName(call.getString("name"));
            String type = FileRules.anyType(call.getString("mimeType"));
            JSObject answer = new JSObject().put("id", pieces.begin(name, type, sizeOf(call)));
            waitForPiece();
            return answer;
        });
    }

    /** One piece of the save {@code id}: its {@code index}, from 0, and its bytes in {@code base64}. */
    @PluginMethod
    public void append(PluginCall call) {
        inPieces(call, () -> {
            pieces.append(call.getString("id"), call.getInt("index", -1), call.getString("base64"));
            waitForPiece();
            return new JSObject();
        });
    }

    /** Resolves when the file is whole and in its place. */
    @PluginMethod
    public void finish(PluginCall call) {
        inPieces(call, () -> {
            pieces.finish(call.getString("id"));
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                show(SAVED);
            }
            return new JSObject();
        });
    }

    /** The page gave the save {@code id} up. */
    @PluginMethod
    public void cancel(PluginCall call) {
        inPieces(call, () -> {
            pieces.cancel(call.getString("id"));
            return new JSObject();
        });
    }

    private interface Step {
        JSObject run() throws SaveError;
    }

    // The page hears of every refusal and tells it, so the app shows nothing.
    private void inPieces(PluginCall call, Step step) {
        try {
            if (!isOriginBound(getBridge())) {
                throw new SaveError(SaveError.ORIGIN);
            }
            call.resolve(step.run());
        } catch (SaveError e) {
            call.reject(e.code, e.code);
        }
    }

    /** JSON has one kind of number, and the bridge several. -1 when it is not a whole one. */
    private static long sizeOf(PluginCall call) {
        Object size = call.getData().opt("size");
        if (!(size instanceof Number)) {
            return -1;
        }
        long whole = ((Number) size).longValue();
        return whole == ((Number) size).doubleValue() ? whole : -1;
    }

    private void waitForPiece() {
        main.removeCallbacks(dropIdle);
        main.postDelayed(dropIdle, PieceSaves.IDLE_MS);
    }

    // Capacitor calls it when the WebView starts another page, a reload included. In the queue, so that it comes after the
    // calls the page before left there.
    @Override
    public void removeAllListeners() {
        super.removeAllListeners();
        execute(pieces::drop);
    }

    @Override
    protected void handleOnDestroy() {
        main.removeCallbacks(dropIdle);
        execute(pieces::drop);
    }

    // --- at once ------------------------------------------------------------------------------------

    @PluginMethod
    public void save(PluginCall call) {
        String name = call.getString("name");
        String type = FileRules.allowedType(call.getString("mimeType"), ALLOWED_TYPES);
        String base64 = call.getString("base64");
        if (!isOriginBound(getBridge()) || !FileRules.isSafeName(name) || type == null || base64 == null) {
            fail(call, null);
            return;
        }
        try {
            byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                saveToDownloads(name, type, bytes);
                show(SAVED);
            } else {
                saveAndShare(name, type, bytes);
            }
            call.resolve();
        } catch (IOException | RuntimeException e) {
            fail(call, e);
        }
    }

    // An old WebView makes Capacitor fall back to a JavaScript interface that any frame of any origin can call.
    static boolean isOriginBound(Bridge bridge) {
        return (
            WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
            !bridge.getConfig().isUsingLegacyBridge()
        );
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private void saveToDownloads(String name, String type, byte[] bytes) throws IOException {
        ContentResolver resolver = getContext().getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, type);
        // Hidden from other apps until the bytes are all there.
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri file = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (file == null) {
            throw new IOException("no entry in Downloads");
        }
        boolean written = false;
        try {
            try (OutputStream out = resolver.openOutputStream(file)) {
                if (out == null) {
                    throw new IOException("no stream for the entry");
                }
                out.write(bytes);
            }
            values.clear();
            values.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(file, values, null, null);
            written = true;
        } finally {
            if (!written) {
                resolver.delete(file, null, null);
            }
        }
    }

    private void saveAndShare(String name, String type, byte[] bytes) throws IOException {
        Context context = getContext();
        File folder = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (folder == null) {
            throw new IOException("no external storage");
        }
        File file = new File(folder, name);
        try (OutputStream out = new FileOutputStream(file)) {
            out.write(bytes);
        }
        share(name, type, file);
    }

    private void share(String name, String type, File file) {
        Context context = getContext();
        Uri shared = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", file);
        Intent send = new Intent(Intent.ACTION_SEND)
            .setType(type)
            .putExtra(Intent.EXTRA_STREAM, shared)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        send.setClipData(ClipData.newRawUri(name, shared));
        getActivity().startActivity(Intent.createChooser(send, name));
    }

    // The site cannot always tell that saving failed, so the app says it.
    private void fail(PluginCall call, Exception cause) {
        show(FAILED);
        call.reject(FAILED, cause);
    }

    private void show(String message) {
        getActivity().runOnUiThread(() -> Toast.makeText(getContext(), message, Toast.LENGTH_LONG).show());
    }
}
