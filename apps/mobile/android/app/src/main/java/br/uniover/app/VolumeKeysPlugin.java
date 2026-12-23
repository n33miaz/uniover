package br.uniover.app;

import android.view.KeyEvent;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginHandle;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Hands the phone's volume buttons to the page while it asks for them, as {@code volumeKey} events. Off by default, and
 * off again when the page reloads or navigates away and when the app leaves the screen.
 */
@CapacitorPlugin(name = VolumeKeysPlugin.NAME)
public class VolumeKeysPlugin extends Plugin {

    static final String NAME = "UniOverVolume";
    static final String EVENT = "volumeKey";

    private final VolumeKeys keys = new VolumeKeys((up, repeat) ->
        notifyListeners(EVENT, new JSObject().put("key", up ? "up" : "down").put("repeat", repeat))
    );

    /** Called with every key of the activity. True when the page took it. */
    static boolean handle(Bridge bridge, KeyEvent event) {
        PluginHandle handle = bridge == null ? null : bridge.getPlugin(NAME);
        return handle != null && ((VolumeKeysPlugin) handle.getInstance()).handle(event);
    }

    private boolean handle(KeyEvent event) {
        // A page that is gone listens to nothing, even if its last request arrives after the next page started.
        if (keys.isOn() && !hasListeners(EVENT)) {
            keys.disable();
        }
        return keys.handle(event);
    }

    /** {@code enabled} (default false) and {@code repeatMs}, the shortest time between two events of a held button. */
    @PluginMethod
    public void setEnabled(PluginCall call) {
        if (!FilesPlugin.isOriginBound(getBridge())) {
            call.reject("The bridge is open to any origin.");
            return;
        }
        if (Boolean.TRUE.equals(call.getBoolean("enabled", false))) {
            Integer repeatMs = call.getInt("repeatMs");
            keys.enable(repeatMs == null ? VolumeKeys.DEFAULT_REPEAT_MS : repeatMs);
        } else {
            keys.disable();
        }
        call.resolve();
    }

    // Capacitor calls it when the WebView starts another page, a reload included.
    @Override
    public void removeAllListeners() {
        super.removeAllListeners();
        keys.disable();
    }

    @Override
    protected void handleOnStop() {
        keys.disable();
    }
}
