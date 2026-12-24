package br.uniover.app.phone;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.MotionEvent;
import android.view.ViewConfiguration;
import android.view.WindowManager;
import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginHandle;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * What a phone browser gives a page and a WebView does not: the share sheet of the system, the screen kept on while the
 * page asks, and the text of the clipboard right after a tap. The site completes the standard functions with it. Every
 * refusal is a code of {@link PhoneError}.
 */
@CapacitorPlugin(name = UniOverPhone.NAME)
public class UniOverPhone extends Plugin {

    static final String NAME = "UniOverPhone";
    static final int MAX_CLIPBOARD = 100_000;
    /** Android tells the chosen app and the end of the sheet apart, in any order. */
    static final long CHOICE_WAIT_MS = 500;
    static final String EXTRA_SHARE = "share";
    static final String SHARE_CHOICE = ".SHARE_CHOICE";

    private static volatile PhoneGuard guard = PhoneGuard.CLOSED;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final AtomicBoolean sharing = new AtomicBoolean();
    private final BroadcastReceiver choice = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent.getIntExtra(EXTRA_SHARE, 0) == share) {
                chosen = true;
            }
        }
    };

    private TapWindow taps;
    private SharedFiles files;
    // These are used on the main thread only.
    private int share;
    private boolean chosen;
    private File folder;
    private boolean onScreen;

    /** The checks of the app, before the bridge starts. */
    public static void use(PhoneGuard checks) {
        guard = checks;
    }

    /** Called with every touch of the activity, before the page gets it. */
    public static void touched(Bridge bridge, MotionEvent event) {
        PluginHandle handle = bridge == null ? null : bridge.getPlugin(NAME);
        if (handle != null) {
            ((UniOverPhone) handle.getInstance()).touched(event);
        }
    }

    private void touched(MotionEvent event) {
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                taps.down(event.getX(), event.getY());
                break;
            case MotionEvent.ACTION_UP:
                taps.up(event.getX(), event.getY(), event.getEventTime());
                break;
            case MotionEvent.ACTION_POINTER_DOWN:
            case MotionEvent.ACTION_CANCEL:
                taps.cancel();
                break;
            default:
                break;
        }
    }

    @Override
    public void load() {
        taps = new TapWindow(ViewConfiguration.get(getContext()).getScaledTouchSlop());
        files = new SharedFiles(getContext().getCacheDir());
        ContextCompat.registerReceiver(
            getContext(),
            choice,
            new IntentFilter(choiceAction()),
            ContextCompat.RECEIVER_NOT_EXPORTED
        );
        execute(() -> files.removeOld(System.currentTimeMillis()));
    }

    // --- share --------------------------------------------------------------------------------------

    /**
     * {@code title}, {@code text}, {@code url} and {@code files} ({@code name}, {@code mimeType}, {@code base64}). Resolves
     * when the person chose where to send it.
     */
    @PluginMethod
    public void share(PluginCall call) {
        if (refused(call)) {
            return;
        }
        if (!sharing.compareAndSet(false, true)) {
            reject(call, PhoneError.BUSY);
            return;
        }
        File copies = null;
        try {
            ShareRequest request = ShareRequest.read(call.getData(), guard);
            files.removeOld(System.currentTimeMillis());
            List<Uri> uris = new ArrayList<>();
            if (!request.files.isEmpty()) {
                copies = files.newFolder();
                String authority = getContext().getPackageName() + ".fileprovider";
                for (File file : files.write(copies, request.files)) {
                    uris.add(FileProvider.getUriForFile(getContext(), authority, file));
                }
            }
            Intent send = send(request, uris);
            File written = copies;
            getActivity().runOnUiThread(() -> open(call, send, written));
        } catch (PhoneError e) {
            giveUp(call, copies, e.code);
        } catch (IOException | RuntimeException e) {
            giveUp(call, copies, PhoneError.UNAVAILABLE);
        }
    }

    private static Intent send(ShareRequest request, List<Uri> uris) {
        boolean many = uris.size() > 1;
        Intent send = new Intent(many ? Intent.ACTION_SEND_MULTIPLE : Intent.ACTION_SEND).setType(request.type());
        if (request.title != null) {
            send.putExtra(Intent.EXTRA_SUBJECT, request.title).putExtra(Intent.EXTRA_TITLE, request.title);
        }
        if (request.text != null) {
            send.putExtra(Intent.EXTRA_TEXT, request.text);
        }
        if (uris.isEmpty()) {
            return send;
        }
        // The permission to read goes with the clip data.
        ClipData clip = ClipData.newRawUri(null, uris.get(0));
        for (Uri uri : uris.subList(1, uris.size())) {
            clip.addItem(new ClipData.Item(uri));
        }
        send.setClipData(clip);
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        if (many) {
            send.putParcelableArrayListExtra(Intent.EXTRA_STREAM, new ArrayList<>(uris));
        } else {
            send.putExtra(Intent.EXTRA_STREAM, uris.get(0));
        }
        return send;
    }

    private void open(PluginCall call, Intent send, File copies) {
        share++;
        chosen = false;
        folder = copies;
        try {
            // Android writes the chosen app into it, so it has to be mutable; the package makes it reach only this app.
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                flags |= PendingIntent.FLAG_MUTABLE;
            }
            Intent answer = new Intent(choiceAction()).setPackage(getContext().getPackageName()).putExtra(EXTRA_SHARE, share);
            PendingIntent chose = PendingIntent.getBroadcast(getContext(), 0, answer, flags);
            startActivityForResult(call, Intent.createChooser(send, null, chose.getIntentSender()), "shareClosed");
        } catch (RuntimeException e) {
            folder = null;
            giveUp(call, copies, PhoneError.UNAVAILABLE);
        }
    }

    @ActivityCallback
    private void shareClosed(PluginCall call, ActivityResult result) {
        if (chosen) {
            shareEnded(call);
        } else {
            main.postDelayed(() -> shareEnded(call), CHOICE_WAIT_MS);
        }
    }

    private void shareEnded(PluginCall call) {
        File copies = folder;
        folder = null;
        if (!chosen) {
            giveUp(call, copies, PhoneError.CANCELLED);
            return;
        }
        sharing.set(false);
        if (call != null) {
            call.resolve();
        }
    }

    private void giveUp(PluginCall call, File copies, String code) {
        SharedFiles.remove(copies);
        sharing.set(false);
        if (call != null) {
            reject(call, code);
        }
    }

    private String choiceAction() {
        return getContext().getPackageName() + SHARE_CHOICE;
    }

    /** By default Capacitor would put the shared content in the saved state, which has no room for files. */
    @Override
    protected Bundle saveInstanceState() {
        return null;
    }

    // --- screen -------------------------------------------------------------------------------------

    /** {@code enabled} (default false). Ends by itself when another page loads and when the app leaves the screen. */
    @PluginMethod
    public void keepScreenOn(PluginCall call) {
        if (refused(call)) {
            return;
        }
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        getActivity().runOnUiThread(() -> {
            if (enabled && !onScreen) {
                reject(call, PhoneError.UNAVAILABLE);
                return;
            }
            setScreenOn(enabled);
            call.resolve();
        });
    }

    private void setScreenOn(boolean on) {
        Activity activity = getActivity();
        if (on) {
            activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        } else {
            activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }
    }

    // --- clipboard ----------------------------------------------------------------------------------

    /** The text of the clipboard as {@code value}, empty when it has none. Once per tap. */
    @PluginMethod
    public void readText(PluginCall call) {
        if (refused(call)) {
            return;
        }
        if (!taps.take(SystemClock.uptimeMillis())) {
            reject(call, PhoneError.NO_TAP);
            return;
        }
        try {
            ClipboardManager clipboard = getContext().getSystemService(ClipboardManager.class);
            ClipData clip = clipboard.getPrimaryClip();
            // Only text that is in the clipboard itself: an address in it is never opened.
            CharSequence text = clip == null || clip.getItemCount() == 0 ? null : clip.getItemAt(0).getText();
            if (text != null && text.length() > MAX_CLIPBOARD) {
                reject(call, PhoneError.TOO_LARGE);
                return;
            }
            call.resolve(new JSObject().put("value", text == null ? "" : text.toString()));
        } catch (RuntimeException e) {
            reject(call, PhoneError.UNAVAILABLE);
        }
    }

    // --- life of the page and of the app ------------------------------------------------------------

    // Capacitor calls it when the WebView starts another page, a reload included.
    @Override
    public void removeAllListeners() {
        super.removeAllListeners();
        taps.clear();
        Runnable off = () -> getActivity().runOnUiThread(() -> setScreenOn(false));
        off.run();
        // Again after the calls the page before left in the queue. A call of the new page comes later than this.
        execute(off);
    }

    @Override
    protected void handleOnStart() {
        onScreen = true;
    }

    @Override
    protected void handleOnStop() {
        onScreen = false;
        setScreenOn(false);
    }

    @Override
    protected void handleOnDestroy() {
        setScreenOn(false);
        getContext().unregisterReceiver(choice);
    }

    // --- what every plugin inherits -----------------------------------------------------------------

    /** There is no event. */
    @Override
    @PluginMethod(returnType = PluginMethod.RETURN_NONE)
    public void addListener(PluginCall call) {
        if (!refused(call)) {
            reject(call, PhoneError.UNSUPPORTED);
        }
    }

    /** There is no permission to ask. */
    @Override
    @PluginMethod
    public void checkPermissions(PluginCall call) {
        if (!refused(call)) {
            reject(call, PhoneError.UNSUPPORTED);
        }
    }

    @Override
    @PluginMethod
    public void requestPermissions(PluginCall call) {
        if (!refused(call)) {
            reject(call, PhoneError.UNSUPPORTED);
        }
    }

    private boolean refused(PluginCall call) {
        if (guard.isOriginBound(getBridge())) {
            return false;
        }
        reject(call, PhoneError.ORIGIN);
        return true;
    }

    private static void reject(PluginCall call, String code) {
        call.reject(code, code);
    }
}
