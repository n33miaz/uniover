package br.uniover.app.climate;

import android.content.Context;
import android.os.Build;
import android.os.SystemClock;
import br.uniover.app.climate.ClimateState.Reading;
import br.uniover.app.climate.gree.GreeFamily;
import br.uniover.app.climate.gree.GreeSetup;
import br.uniover.app.tv.core.AddressRules;
import br.uniover.app.tv.core.AndroidNetwork;
import br.uniover.app.tv.core.FoundTv;
import br.uniover.app.tv.core.KeystoreVault;
import br.uniover.app.tv.core.LocalWake;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvRules;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CompletableFuture;
import java.util.function.Function;
import java.util.regex.Pattern;
import org.json.JSONObject;

/**
 * Lets the site control the air conditioners of the current network. The page asks by opaque ids and closed lists; it never
 * gives or receives an address, a key or raw bytes. Every refusal is a code of {@link TvError} or {@link ClimateCodes}.
 */
@CapacitorPlugin(
    name = UniOverClimate.NAME,
    permissions = @Permission(alias = UniOverClimate.LOCAL_NETWORK, strings = { LocalWake.PERMISSION })
)
public class UniOverClimate extends Plugin {

    static final String NAME = "UniOverClimate";
    static final String LOCAL_NETWORK = "localNetwork";
    private static final int LOCAL_NETWORK_SDK = 37;
    /** Goes up when the page needs to know that a method changed. */
    private static final int VERSION = 1;
    private static final int WIFI_NAME_MAX_BYTES = 32;
    /** What WPA takes, or nothing for an open network. */
    private static final Pattern WIFI_PASSWORD = Pattern.compile("|[\\x20-\\x7e]{8,63}");

    /** What the tests replace: the units, the network and the version of Android. */
    interface Parts {
        ClimateUnits units(Context context);

        boolean asksPermission();
    }

    static Parts parts = new Parts() {
        @Override
        public ClimateUnits units(Context context) {
            ClimateLimits limits = new ClimateLimits();
            AndroidNetwork network = new AndroidNetwork(context);
            return new ClimateUnits(
                new GreeFamily(network, GreeSetup.PRIVATE, address -> AddressRules.allows(address, network.current()), limits),
                new GreeSetup(new AndroidUnitNetwork(context), GreeSetup.PRIVATE, limits),
                new PairedTvs(new File(context.getNoBackupFilesDir(), "climate"), new KeystoreVault()),
                network,
                limits,
                SystemClock::elapsedRealtime
            );
        }

        @Override
        public boolean asksPermission() {
            return Build.VERSION.SDK_INT >= LOCAL_NETWORK_SDK;
        }
    };

    private ClimateUnits units;

    @Override
    public void load() {
        units = parts.units(getContext());
    }

    // --- the page ---------------------------------------------------------------------------------

    /** {@code joins}: this Android can ask for the network of a unit that is not on the Wi-Fi yet. */
    @PluginMethod
    public void info(PluginCall call) {
        if (!refused(call)) {
            call.resolve(
                new JSObject()
                    .put("version", VERSION)
                    .put("families", new JSArray().put(units.family()))
                    .put("needsPermission", needsPermission())
                    .put("joins", AndroidUnitNetwork.isOffered())
            );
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
        answer(call, units.search(), found -> {
            JSArray list = new JSArray();
            for (FoundTv unit : found) {
                list.put(shape(unit.id(), unit.family(), unit.name()));
            }
            return new JSObject().put("units", list);
        });
    }

    @PermissionCallback
    private void permissionAnswered(PluginCall call) {
        if (needsPermission()) {
            reject(call, TvError.PERMISSION);
        } else {
            discover(call);
        }
    }

    /** {@code id}: of the last searches. */
    @PluginMethod
    public void connect(PluginCall call) {
        if (!refusedOffline(call)) {
            answer(call, units.connect(call.getString("id")), unit -> new JSObject().put("unit", shape(unit)));
        }
    }

    /**
     * Gives the {@code name} and the {@code password} of the Wi-Fi of the home to a unit that is not on it yet. They go to the
     * unit and nowhere else, this answer included.
     */
    @PluginMethod
    public void sendWifi(PluginCall call) {
        if (refusedOffline(call)) {
            return;
        }
        String name = call.getString("name");
        String password = call.getString("password");
        if (!isWifiName(name) || password == null || !WIFI_PASSWORD.matcher(password).matches()) {
            reject(call, TvError.INVALID);
            return;
        }
        answer(call, units.sendWifi(name, password), done -> new JSObject());
    }

    private static boolean isWifiName(String name) {
        return (
            name != null &&
            !name.isEmpty() &&
            name.getBytes(StandardCharsets.UTF_8).length <= WIFI_NAME_MAX_BYTES &&
            name.chars().noneMatch(Character::isISOControl)
        );
    }

    @PluginMethod
    public void state(PluginCall call) {
        if (!refusedOffline(call)) {
            answer(call, units.read(call.getString("id")), UniOverClimate::shape);
        }
    }

    /** The whole state: {@code power}, {@code mode}, {@code target} and {@code fan}. Answers with what the unit says after it. */
    @PluginMethod
    public void apply(PluginCall call) {
        if (refusedOffline(call)) {
            return;
        }
        Boolean power = call.getBoolean("power");
        String mode = call.getString("mode");
        String fan = call.getString("fan");
        Integer target = call.getInt("target");
        if (
            power == null ||
            isOfAnotherType(call, "mode", mode) ||
            isOfAnotherType(call, "target", target) ||
            isOfAnotherType(call, "fan", fan) ||
            (mode != null && !ClimateState.MODES.contains(mode)) ||
            (fan != null && !ClimateState.FANS.contains(fan))
        ) {
            reject(call, TvError.INVALID);
            return;
        }
        ClimateState wanted = new ClimateState(power, mode, target, null, fan);
        answer(call, units.apply(call.getString("id"), wanted), UniOverClimate::shape);
    }

    /** Capacitor reads a value of another type as {@code null}, the same as one that did not come. */
    private static boolean isOfAnotherType(PluginCall call, String name, Object read) {
        return read == null && !call.getData().isNull(name);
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

    private boolean refused(PluginCall call) {
        if (LocalWake.isOriginBound(getBridge())) {
            return false;
        }
        reject(call, TvError.ORIGIN);
        return true;
    }

    private boolean refusedOffline(PluginCall call) {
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
        return parts.asksPermission() && getPermissionState(LOCAL_NETWORK) != PermissionState.GRANTED;
    }

    private static void reject(PluginCall call, String code) {
        call.reject(code, code);
    }

    private static <T> void answer(PluginCall call, CompletableFuture<T> work, Function<T, JSObject> shape) {
        work.whenComplete((value, error) -> {
            if (error == null) {
                call.resolve(shape.apply(value));
            } else {
                reject(call, error instanceof TvError known ? known.code : TvError.FAILED);
            }
        });
    }

    private static JSObject shape(PairedTv unit) {
        return shape(unit.id(), unit.family(), unit.name());
    }

    private static JSObject shape(String id, String family, String name) {
        return new JSObject().put("id", id).put("family", family).put("name", name);
    }

    /** What the unit does not tell is {@code null}, as in the contract of the module, and never left out. */
    private static JSObject shape(Reading reading) {
        ClimateState state = reading.state();
        ClimateState.Can can = reading.can();
        return new JSObject()
            .put(
                "state",
                new JSObject()
                    .put("power", state.power())
                    .put("mode", told(state.mode()))
                    .put("target", told(state.target()))
                    .put("current", told(state.current()))
                    .put("fan", told(state.fan()))
            )
            .put(
                "can",
                new JSObject()
                    .put("modes", new JSArray(can.modes()))
                    .put("fan", new JSArray(can.fan()))
                    .put("min", can.min())
                    .put("max", can.max())
                    .put("step", can.step())
                    .put("offTimer", false)
            );
    }

    private static Object told(Object value) {
        return value == null ? JSONObject.NULL : value;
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
