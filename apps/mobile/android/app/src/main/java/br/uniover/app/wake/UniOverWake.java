package br.uniover.app.wake;

import android.content.Context;
import android.os.Build;
import br.uniover.app.tv.core.KeystoreVault;
import br.uniover.app.tv.core.LocalWake;
import br.uniover.app.tv.core.TvError;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.util.regex.Pattern;

/**
 * Turns a PC of the current network on. The page hands over the hardware address while the PC is connected and later names
 * only the PC; the app never gives the address back. Every refusal is a code of {@link TvError}.
 */
@CapacitorPlugin(
    name = UniOverWake.NAME,
    permissions = @Permission(alias = UniOverWake.LOCAL_NETWORK, strings = { LocalWake.PERMISSION })
)
public class UniOverWake extends Plugin {

    static final String NAME = "UniOverWake";
    static final String LOCAL_NETWORK = "localNetwork";
    private static final int LOCAL_NETWORK_SDK = 37;
    /** Goes up when the page needs to know that a method changed. */
    private static final int VERSION = 1;
    /** The id the API gives to a PC. */
    private static final Pattern PC_ID = Pattern.compile("[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}");

    /** What the tests replace: the network, the file and the version of Android. */
    interface Parts {
        LocalWake wake(Context context);

        KnownPcs pcs(Context context);

        boolean asksPermission();
    }

    static Parts parts = new Parts() {
        @Override
        public LocalWake wake(Context context) {
            return new LocalWake(context);
        }

        @Override
        public KnownPcs pcs(Context context) {
            return new KnownPcs(new File(context.getNoBackupFilesDir(), "pcs"), new KeystoreVault(), KnownPcs.MAX);
        }

        @Override
        public boolean asksPermission() {
            return Build.VERSION.SDK_INT >= LOCAL_NETWORK_SDK;
        }
    };

    private LocalWake wake;
    private KnownPcs pcs;

    @Override
    public void load() {
        wake = parts.wake(getContext());
        pcs = parts.pcs(getContext());
    }

    /** {@code known}: this phone remembers the PC. {@code localNetwork}: it is on Wi-Fi or cable now. */
    @PluginMethod
    public void info(PluginCall call) {
        String id = pcOf(call);
        if (id == null) {
            return;
        }
        try {
            call.resolve(
                new JSObject()
                    .put("version", VERSION)
                    .put("known", pcs.get(id) != null)
                    .put("localNetwork", wake.hasNetwork())
                    .put("needsPermission", needsPermission())
            );
        } catch (TvError e) {
            reject(call, e.code);
        }
    }

    @PluginMethod
    public void remember(PluginCall call) {
        String id = pcOf(call);
        if (id == null) {
            return;
        }
        String mac = call.getString("mac");
        if (!LocalWake.isDevice(mac)) {
            reject(call, TvError.INVALID);
            return;
        }
        try {
            pcs.put(id, mac);
            call.resolve();
        } catch (TvError e) {
            reject(call, e.code);
        }
    }

    /** Resolves when the packets left. The page explains why before Android asks for the local network. */
    @PluginMethod
    public void wake(PluginCall call) {
        String id = pcOf(call);
        if (id == null) {
            return;
        }
        if (needsPermission()) {
            requestPermissionForAlias(LOCAL_NETWORK, call, "permissionAnswered");
            return;
        }
        send(call, id);
    }

    @PermissionCallback
    private void permissionAnswered(PluginCall call) {
        if (needsPermission()) {
            reject(call, TvError.PERMISSION);
            return;
        }
        // Android answers on the main thread, where nothing may use the network.
        getBridge().execute(() -> send(call, call.getString("id")));
    }

    private void send(PluginCall call, String id) {
        try {
            String mac = pcs.get(id);
            if (mac == null) {
                throw new TvError(TvError.NOT_FOUND);
            }
            wake.wake(mac);
            call.resolve();
        } catch (TvError e) {
            reject(call, e.code);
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

    /** The permission is only asked when the person turns a PC on. */
    @Override
    @PluginMethod
    public void requestPermissions(PluginCall call) {
        reject(call, TvError.UNSUPPORTED);
    }

    // --- checks -------------------------------------------------------------------------------------

    /** The PC of the call; {@code null} when the call was refused. */
    private String pcOf(PluginCall call) {
        if (refused(call)) {
            return null;
        }
        String id = call.getString("id");
        if (id == null || !PC_ID.matcher(id).matches()) {
            reject(call, TvError.INVALID);
            return null;
        }
        return id;
    }

    private boolean refused(PluginCall call) {
        if (LocalWake.isOriginBound(getBridge())) {
            return false;
        }
        reject(call, TvError.ORIGIN);
        return true;
    }

    private boolean needsPermission() {
        return parts.asksPermission() && getPermissionState(LOCAL_NETWORK) != PermissionState.GRANTED;
    }

    private static void reject(PluginCall call, String code) {
        call.reject(code, code);
    }
}
