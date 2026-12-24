package br.uniover.app.schedule;

import android.os.Build;
import androidx.webkit.WebViewFeature;
import br.uniover.app.tv.core.TvError;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * What the plugins of this package share: who may call them, and the question about notifications. Each declares the
 * permission as {@link #NOTICES}. Every refusal is a code of {@link TvError}, or {@link Timers#NO_ALARM}.
 */
public abstract class SchedulePlugin extends Plugin {

    static final String NOTICES = "notifications";
    /** By name: the constant only exists from Android 13 on. */
    static final String NOTICES_PERMISSION = "android.permission.POST_NOTIFICATIONS";

    /** Ends a call whose work is done. Android asks the person once in all; whatever the answer is, the work stays. */
    final void resolveAskingForNotices(PluginCall call, int sdk) {
        if (sdk >= Build.VERSION_CODES.TIRAMISU && getPermissionState(NOTICES) == PermissionState.PROMPT) {
            requestPermissionForAlias(NOTICES, call, "noticesAnswered");
            return;
        }
        call.resolve();
    }

    @PermissionCallback
    private void noticesAnswered(PluginCall call) {
        call.resolve();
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

    /** The permission is only asked when the person sets something that ends in a notification. */
    @Override
    @PluginMethod
    public void requestPermissions(PluginCall call) {
        reject(call, TvError.UNSUPPORTED);
    }

    // --- checks -----------------------------------------------------------------------------------

    /** The same rule as the other plugins of the app: only when the bridge is bound to the origin of the site. */
    final boolean refused(PluginCall call) {
        if (
            WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
            !getBridge().getConfig().isUsingLegacyBridge()
        ) {
            return false;
        }
        reject(call, TvError.ORIGIN);
        return true;
    }

    static void reject(PluginCall call, String code) {
        call.reject(code, code);
    }
}
