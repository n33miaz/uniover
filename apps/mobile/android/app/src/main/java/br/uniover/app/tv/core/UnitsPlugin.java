package br.uniover.app.tv.core;

import android.content.Context;
import android.os.Build;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.concurrent.CompletableFuture;
import java.util.function.Function;

/**
 * The half of the bridge that the plugins of {@link HomeUnits} have in common. The page asks by opaque ids and closed lists; it
 * never receives an address, a key or raw bytes. Every refusal is a code, and nothing is logged. Each plugin declares the
 * permission {@link #LOCAL_NETWORK}.
 */
public abstract class UnitsPlugin<U extends HomeUnits> extends Plugin {

    public static final String LOCAL_NETWORK = "localNetwork";
    private static final int LOCAL_NETWORK_SDK = 37;

    /** What the tests replace: the units, the network and the version of Android. */
    public interface Parts<U extends HomeUnits> {
        U units(Context context);

        default boolean asksPermission() {
            return Build.VERSION.SDK_INT >= LOCAL_NETWORK_SDK;
        }
    }

    protected U units;

    protected abstract Parts<U> parts();

    /** The {@code version} of the bridge and what only this plugin tells. */
    protected abstract JSObject about();

    /** Searches and answers with what was found: {@code units}. */
    protected abstract void search(PluginCall call);

    @Override
    public void load() {
        units = parts().units(getContext());
    }

    // --- the page ---------------------------------------------------------------------------------

    @PluginMethod
    public void info(PluginCall call) {
        if (!refused(call)) {
            call.resolve(about().put("families", new JSArray().put(units.family())).put("needsPermission", needsPermission()));
        }
    }

    @PluginMethod
    public void list(PluginCall call) {
        if (refused(call)) {
            return;
        }
        JSArray list = new JSArray();
        try {
            for (PairedTv unit : units.list()) {
                list.put(shape(unit));
            }
        } catch (TvError e) {
            reject(call, e.code);
            return;
        }
        call.resolve(new JSObject().put("units", list));
    }

    /** The page explains why before Android asks for the local network. */
    @PluginMethod
    public void discover(PluginCall call) {
        if (refused(call)) {
            return;
        }
        if (needsPermission()) {
            requestPermissionForAlias(LOCAL_NETWORK, call, "permissionAnswered");
            return;
        }
        search(call);
    }

    @PermissionCallback
    private void permissionAnswered(PluginCall call) {
        if (needsPermission()) {
            reject(call, TvError.PERMISSION);
        } else {
            discover(call);
        }
    }

    /** Only the hash of what tells this unit from the others in {@code account}: the same on every phone of the account. */
    @PluginMethod
    public void accountHash(PluginCall call) {
        if (refused(call)) {
            return;
        }
        String account = call.getString("account");
        if (!TvRules.isAccount(account)) {
            reject(call, TvError.INVALID);
            return;
        }
        answer(call, units.accountHash(call.getString("id"), account), hash -> new JSObject().put("hash", hash));
    }

    @PluginMethod
    public void forget(PluginCall call) {
        if (!refused(call)) {
            answer(call, units.forget(call.getString("id")), done -> new JSObject());
        }
    }

    // --- what every plugin inherits -----------------------------------------------------------------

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

    /** The permission is only asked by a search. */
    @Override
    @PluginMethod
    public void requestPermissions(PluginCall call) {
        reject(call, TvError.UNSUPPORTED);
    }

    // --- checks and answers -------------------------------------------------------------------------

    protected final boolean refused(PluginCall call) {
        if (LocalWake.isOriginBound(getBridge())) {
            return false;
        }
        reject(call, TvError.ORIGIN);
        return true;
    }

    protected final boolean refusedOffline(PluginCall call) {
        if (refused(call)) {
            return true;
        }
        if (needsPermission()) {
            reject(call, TvError.PERMISSION);
            return true;
        }
        return false;
    }

    private boolean needsPermission() {
        return parts().asksPermission() && getPermissionState(LOCAL_NETWORK) != PermissionState.GRANTED;
    }

    protected static void reject(PluginCall call, String code) {
        call.reject(code, code);
    }

    protected static <T> void answer(PluginCall call, CompletableFuture<T> work, Function<T, JSObject> shape) {
        work.whenComplete((value, error) -> {
            if (error == null) {
                call.resolve(shape.apply(value));
            } else {
                reject(call, error instanceof TvError known ? known.code : TvError.FAILED);
            }
        });
    }

    protected static JSObject shape(PairedTv unit) {
        return shape(unit.id(), unit.family(), unit.name());
    }

    protected static JSObject shape(String id, String family, String name) {
        return new JSObject().put("id", id).put("family", family).put("name", name);
    }

    // --- life of the page and of the app ------------------------------------------------------------

    // Capacitor calls it when the WebView starts another page, a reload included.
    @Override
    public void removeAllListeners() {
        super.removeAllListeners();
        if (units != null) {
            units.cancelPending();
        }
    }

    @Override
    protected void handleOnStart() {
        units.setVisible(true);
    }

    @Override
    protected void handleOnStop() {
        units.setVisible(false);
    }

    @Override
    protected void handleOnDestroy() {
        units.close();
    }
}
