package br.uniover.app;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.widget.Toast;
import androidx.annotation.RequiresApi;
import androidx.core.content.FileProvider;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.Bridge;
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
 * sheet lets the person keep it elsewhere.
 */
@CapacitorPlugin(name = "UniOverFiles")
public class FilesPlugin extends Plugin {

    private static final Set<String> ALLOWED_TYPES = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList("application/json", "text/csv", "image/jpeg", "image/png", "image/webp"))
    );

    private static final String SAVED = "Arquivo salvo em Downloads.";
    private static final String FAILED = "Não foi possível salvar o arquivo.";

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
