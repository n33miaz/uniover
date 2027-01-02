package br.uniover.app.vacuum;

import android.content.Context;
import android.net.wifi.WifiManager;
import android.os.SystemClock;
import br.uniover.app.R;
import br.uniover.app.seal.CodeWindow;
import br.uniover.app.seal.KeySeal;
import br.uniover.app.seal.WrongCodes;
import br.uniover.app.tv.core.AddressRules;
import br.uniover.app.tv.core.AndroidNetwork;
import br.uniover.app.tv.core.KeystoreVault;
import br.uniover.app.tv.core.LocalWake;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.UnitsPlugin;
import br.uniover.app.vacuum.tuya.TuyaCloud;
import br.uniover.app.vacuum.tuya.TuyaFamily;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import java.io.File;
import java.util.List;
import java.util.regex.Pattern;
import org.json.JSONObject;

/**
 * Lets the site control the robot vacuums of the current network. The page gives the key of a robot, or the access of the
 * project that knows it, once, to connect the robot, and no answer has them, except sealed to a PC. Every refusal is a code of
 * {@link br.uniover.app.tv.core.TvError} or {@link VacuumCodes}.
 */
@CapacitorPlugin(
    name = UniOverVacuum.NAME,
    permissions = @Permission(alias = UnitsPlugin.LOCAL_NETWORK, strings = { LocalWake.PERMISSION })
)
public class UniOverVacuum extends UnitsPlugin<VacuumUnits> implements CodeWindow.Owner {

    static final String NAME = "UniOverVacuum";
    /** Goes up when the page needs to know that a method changed. */
    private static final int VERSION = 3;

    /** The form that {@code contracts} gives to the id of a robot in the API. */
    private static final KeySeal.Purpose KEY = new KeySeal.Purpose(
        "uniover-vacuum-key-v1",
        Pattern.compile("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")
    );

    interface Parts extends UnitsPlugin.Parts<VacuumUnits> {}

    static Parts parts = context -> {
        VacuumLimits limits = new VacuumLimits();
        AndroidNetwork network = new AndroidNetwork(context);
        return new VacuumUnits(
            new TuyaFamily(
                network,
                AddressRules::broadcast,
                address -> AddressRules.allows(address, network.current()),
                () -> holdBroadcasts(context),
                limits,
                new TuyaCloud(limits)
            ),
            new PairedTvs(new File(context.getNoBackupFilesDir(), "vacuum"), new KeystoreVault()),
            network,
            limits,
            SystemClock::elapsedRealtime
        );
    };

    /** Without the lock, Android may drop what a device sends to the whole network. */
    private static AutoCloseable holdBroadcasts(Context context) {
        WifiManager wifi = context.getApplicationContext().getSystemService(WifiManager.class);
        if (wifi == null) {
            return () -> {};
        }
        WifiManager.MulticastLock lock = wifi.createMulticastLock("uniover-vacuum");
        lock.acquire();
        return lock::release;
    }

    /** Of the whole run of the app: another activity goes on with the same count. */
    static WrongCodes wrongCodes = new WrongCodes(SystemClock::elapsedRealtime);

    private final CodeWindow codeWindow = new CodeWindow(
        this::getActivity,
        new CodeWindow.Words(
            R.string.vacuum_key_title,
            R.string.vacuum_key_code,
            R.string.vacuum_key_unnamed,
            R.string.tv_access_wrong,
            R.string.tv_access_cancel,
            R.string.tv_access_confirm
        ),
        new VacuumLimits().keyMs,
        wrongCodes,
        this::execute
    );

    @Override
    protected Parts parts() {
        return parts;
    }

    // --- the page ---------------------------------------------------------------------------------

    @Override
    protected JSObject about() {
        return new JSObject().put("version", VERSION);
    }

    /** {@code known}: whether the app can control it. The others are only shown. */
    @Override
    protected void search(PluginCall call) {
        answer(call, units.search(), found -> {
            JSArray list = new JSArray();
            for (FoundRobot robot : found) {
                list.put(
                    shape(robot.id(), robot.family(), robot.name())
                        .put("version", told(robot.version()))
                        .put("known", robot.known())
                );
            }
            return new JSObject().put("units", list);
        });
    }

    /** {@code id}: of the last searches. {@code key}: the local key of the robot, which is kept only after it opens an answer. */
    @PluginMethod
    public void connect(PluginCall call) {
        if (!refusedOffline(call)) {
            answer(call, units.connect(call.getString("id"), call.getString("key")), unit ->
                new JSObject().put("unit", shape(unit))
            );
        }
    }

    /**
     * As {@link #connect}, with the key that the maker of the platform gives to the project of the person. {@code region}: a word
     * of the list of {@link TuyaCloud}. {@code accessId} and {@code accessSecret} are forgotten when it ends.
     */
    @PluginMethod
    public void connectByProject(PluginCall call) {
        if (!refusedOffline(call)) {
            answer(
                call,
                units.connectByProject(
                    call.getString("id"),
                    call.getString("region"),
                    call.getString("accessId"),
                    call.getString("accessSecret")
                ),
                unit -> new JSObject().put("unit", shape(unit))
            );
        }
    }

    @PluginMethod
    public void state(PluginCall call) {
        if (!refusedOffline(call)) {
            answer(call, units.read(call.getString("id")), UniOverVacuum::shape);
        }
    }

    /** One {@code control} and its {@code value}, which an action does not have. Answers with what the robot says after it. */
    @PluginMethod
    public void command(PluginCall call) {
        if (!refusedOffline(call)) {
            Object value = call.getData().isNull("value") ? null : call.getData().opt("value");
            answer(call, units.command(call.getString("id"), call.getString("control"), value), UniOverVacuum::shape);
        }
    }

    /**
     * Seals the key of the robot {@code id} to one PC: {@code sealed}, which only that PC opens, and only for this delivery. The
     * person types the code of the PC in a window of the app, which the page neither fills nor reads. The window has the name that
     * this phone keeps for the robot. {@code robotId}: the one of the API. The network is not used. A second call cancels the
     * first.
     */
    @PluginMethod
    public void giveKey(PluginCall call) {
        if (refused(call)) {
            return;
        }
        CodeWindow.Request window;
        KeySeal seal;
        try {
            window = codeWindow.next();
            seal = new KeySeal(
                KEY,
                call.getString("agentId"),
                call.getString("robotId"),
                call.getString("transferId"),
                call.getString("publicKey")
            );
        } catch (TvError e) {
            reject(call, e.code);
            return;
        }
        answer(call, units.giveKey(call.getString("id"), seal, window), sealed -> new JSObject().put("sealed", sealed));
    }

    // --- answers ------------------------------------------------------------------------------------

    private static JSObject shape(List<Control> controls) {
        JSArray list = new JSArray();
        for (Control control : controls) {
            JSObject line = new JSObject()
                .put("id", control.id())
                .put("kind", control.kind())
                .put("place", control.place())
                .put("label", control.label());
            if (!Control.ACTION.equals(control.kind())) {
                line.put("value", told(control.value()));
            }
            if (!control.options().isEmpty()) {
                JSArray options = new JSArray();
                for (Control.Option option : control.options()) {
                    options.put(new JSObject().put("id", option.id()).put("label", option.label()));
                }
                line.put("options", options);
            }
            if (control.unit() != null) {
                line.put("unit", control.unit());
            }
            list.put(line);
        }
        return new JSObject().put("controls", list);
    }

    private static Object told(Object value) {
        return value == null ? JSONObject.NULL : value;
    }

    // --- life of the page and of the app ------------------------------------------------------------

    @Override
    public CodeWindow codeWindow() {
        return codeWindow;
    }

    @Override
    public void removeAllListeners() {
        super.removeAllListeners();
        codeWindow.leaveScreen();
    }

    @Override
    protected void handleOnStop() {
        super.handleOnStop();
        codeWindow.cancel();
    }

    @Override
    protected void handleOnDestroy() {
        codeWindow.cancel();
        super.handleOnDestroy();
    }
}
