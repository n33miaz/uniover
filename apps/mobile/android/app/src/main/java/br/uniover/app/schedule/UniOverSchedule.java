package br.uniover.app.schedule;

import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.webkit.WebViewFeature;
import br.uniover.app.tv.core.TvError;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Lets the site choose when this phone turns off a TV it paired. The TVs are the opaque ids of {@code UniOverTv}. Every
 * refusal is a code of {@link TvError}, or {@link Timers#NO_ALARM}.
 */
@CapacitorPlugin(
    name = UniOverSchedule.NAME,
    permissions = @Permission(alias = UniOverSchedule.NOTICES, strings = { UniOverSchedule.NOTICES_PERMISSION })
)
public class UniOverSchedule extends Plugin {

    static final String NAME = "UniOverSchedule";
    static final String NOTICES = "notifications";
    /** By name: the constant only exists from Android 13 on. */
    static final String NOTICES_PERMISSION = "android.permission.POST_NOTIFICATIONS";
    private static final String LOCAL_NETWORK_PERMISSION = "android.permission.ACCESS_LOCAL_NETWORK";
    private static final int LOCAL_NETWORK_SDK = 37;

    /** What the tests replace: the timers and the version of Android. */
    interface Parts {
        Timers timers(Context context);

        int sdk();
    }

    static Parts parts = new Parts() {
        @Override
        public Timers timers(Context context) {
            return Schedule.of(context).timers;
        }

        @Override
        public int sdk() {
            return Build.VERSION.SDK_INT;
        }
    };

    private Timers timers;

    @Override
    public void load() {
        timers = parts.timers(getContext());
        // An app stopped by hand lost its alarms, and Android does not tell it.
        getBridge().execute(() -> {
            try {
                timers.restore(false);
            } catch (TvError e) {
                // The next opening tries again.
            }
        });
    }

    // --- the page ---------------------------------------------------------------------------------

    /** {@code active} and {@code last}, each with {@code dueAt} (ms since 1970) and {@code state}, or absent. */
    @PluginMethod
    public void get(PluginCall call) {
        if (refused(call)) {
            return;
        }
        try {
            Timers.View view = timers.get(call.getString("id"));
            call.resolve(new JSObject().put("active", shape(view.active())).put("last", shape(view.last())));
        } catch (TvError e) {
            reject(call, e.code);
        }
    }

    /** Takes the place of the timer the TV had. The timer is set before the question about notifications. */
    @PluginMethod
    public void set(PluginCall call) {
        if (refused(call)) {
            return;
        }
        Long dueAt = call.getLong("dueAt");
        if (dueAt == null) {
            reject(call, TvError.INVALID);
            return;
        }
        if (parts.sdk() >= LOCAL_NETWORK_SDK && !isGranted(LOCAL_NETWORK_PERMISSION)) {
            // Without it the phone would not reach the TV at the time; the remote is what asks for it.
            reject(call, TvError.PERMISSION);
            return;
        }
        try {
            timers.set(call.getString("id"), dueAt);
        } catch (TvError e) {
            reject(call, e.code);
            return;
        }
        if (parts.sdk() >= Build.VERSION_CODES.TIRAMISU && getPermissionState(NOTICES) == PermissionState.PROMPT) {
            requestPermissionForAlias(NOTICES, call, "noticesAnswered");
            return;
        }
        call.resolve();
    }

    /** Whatever the answer is, the timer stays. */
    @PermissionCallback
    private void noticesAnswered(PluginCall call) {
        call.resolve();
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        if (refused(call)) {
            return;
        }
        try {
            timers.cancel(call.getString("id"));
            call.resolve();
        } catch (TvError e) {
            reject(call, e.code);
        }
    }

    private static JSObject shape(Timer timer) {
        return timer == null ? null : new JSObject().put("dueAt", timer.dueAt()).put("state", timer.state());
    }

    // --- what every plugin inherits ---------------------------------------------------------------

    @Override
    @PluginMethod(returnType = PluginMethod.RETURN_NONE)
    public void addListener(PluginCall call) {
        if (!refused(call)) {
            super.addListener(call);
        }
    }

    @Override
    @PluginMethod
    public void checkPermissions(PluginCall call) {
        if (!refused(call)) {
            super.checkPermissions(call);
        }
    }

    /** The permission is only asked when the person sets a timer. */
    @Override
    @PluginMethod
    public void requestPermissions(PluginCall call) {
        reject(call, TvError.UNSUPPORTED);
    }

    // --- checks -----------------------------------------------------------------------------------

    /** The same rule as the other plugins of the app: only when the bridge is bound to the origin of the site. */
    private boolean refused(PluginCall call) {
        if (
            WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
            !getBridge().getConfig().isUsingLegacyBridge()
        ) {
            return false;
        }
        reject(call, TvError.ORIGIN);
        return true;
    }

    private boolean isGranted(String permission) {
        return getContext().checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    private static void reject(PluginCall call, String code) {
        call.reject(code, code);
    }

    // --- life of the app --------------------------------------------------------------------------

    @Override
    protected void handleOnStart() {
        Schedule.visible = true;
    }

    @Override
    protected void handleOnStop() {
        Schedule.visible = false;
    }
}
