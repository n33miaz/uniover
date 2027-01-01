package br.uniover.app.tv.core;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.SystemClock;
import androidx.core.content.pm.PackageInfoCompat;
import br.uniover.app.R;
import br.uniover.app.seal.CodeWindow;
import br.uniover.app.seal.KeySeal;
import br.uniover.app.seal.WrongCodes;
import br.uniover.app.tv.adb.AdbTools;
import br.uniover.app.tv.adb.AdbTvs;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginHandle;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.Locale;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;
import java.util.regex.Pattern;

import static br.uniover.app.tv.core.TvPluginCalls.answer;
import static br.uniover.app.tv.core.TvPluginCalls.isOriginBound;
import static br.uniover.app.tv.core.TvPluginCalls.reject;

/**
 * Lets the site control the TVs of the current network. The page asks by opaque ids and closed lists; it never gives or
 * receives an address, a port, a key or raw bytes, except a permission sealed to a PC, which it cannot open. Every refusal is
 * a code of {@link TvError}.
 */
@CapacitorPlugin(
    name = UniOverTv.NAME,
    permissions = @Permission(alias = UniOverTv.LOCAL_NETWORK, strings = { UniOverTv.LOCAL_NETWORK_PERMISSION })
)
public class UniOverTv extends Plugin implements TvSessions.Events {

    static final String NAME = "UniOverTv";
    static final String STATE_EVENT = "tvState";
    static final String PAIRING_EVENT = "tvPairing";
    static final String FOUND_EVENT = "tvFound";
    static final String ACCEPTANCE_EVENT = "tvAccept";
    static final String LOCAL_NETWORK = "localNetwork";
    /** By name: the constant only exists from the SDK of Android 17 on. */
    static final String LOCAL_NETWORK_PERMISSION = "android.permission.ACCESS_LOCAL_NETWORK";
    private static final int LOCAL_NETWORK_SDK = 37;
    /** Goes up when the page needs to know that a method changed. */
    private static final int VERSION = 3;
    /** The limits the agent contract gives to the memory of a cleanup. */
    private static final int LIGHT_MIN_MB = 64;
    private static final int LIGHT_MAX_MB = 512;

    /** The form that {@code contracts} gives to the id of a TV. */
    private static final KeySeal.Purpose ACCESS = new KeySeal.Purpose(
        "uniover-tv-access-v1",
        Pattern.compile("[0-9A-Za-z_-]{8,64}")
    );

    /** What the tests replace: the family and the network. */
    interface Parts {
        TvSessions sessions(UniOverTv plugin);

        boolean asksPermission();
    }

    static Parts parts = new Parts() {
        @Override
        public TvSessions sessions(UniOverTv plugin) {
            return plugin.create();
        }

        @Override
        public boolean asksPermission() {
            return Build.VERSION.SDK_INT >= LOCAL_NETWORK_SDK;
        }
    };

    /** Of the whole run of the app: another activity goes on with the same count. */
    static WrongCodes wrongCodes = new WrongCodes(SystemClock::elapsedRealtime);

    private final TvLimits limits = new TvLimits();
    private final Supplier<Activity> screen = this::getActivity;
    private final CodeWindow codeWindow = new CodeWindow(
        this::getActivity,
        new CodeWindow.Words(
            R.string.tv_access_title,
            R.string.tv_access_code,
            R.string.tv_access_unnamed,
            R.string.tv_access_wrong,
            R.string.tv_access_cancel,
            R.string.tv_access_confirm
        ),
        limits.permissionMs,
        wrongCodes
    );
    /** How many times the page, or its screen, became another one. */
    private final AtomicInteger screensLeft = new AtomicInteger();
    /** The same count, as the queue of the plugins reaches each change: behind it, a call is of a screen that is gone. */
    private volatile int screensLeftInQueue;
    private TvStack stack;
    AndroidNetwork network;
    private AndroidNetwork.Watch watch;
    private TvSessions sessions;
    private CommandCounter counter;
    TvTools tools;
    /** The remote asks for the permission once per run of the app; "Add TV" asks each time. */
    private boolean askedOnWake;
    /** The time of the wake that waits for the permission. */
    private TimeLeft waitingWake;

    private TvSessions create() {
        Context context = getContext();
        stack = TvStack.of(context);
        stack.showOn(screen);
        network = stack.network;
        tools = AdbTools.create(
            context,
            stack.adb,
            context.getNoBackupFilesDir(),
            stack.vault,
            limits,
            SystemClock::elapsedRealtime
        );
        TvSessions made = new TvSessions(
            stack.families,
            stack.tvs,
            network,
            stack.rule,
            limits,
            SystemClock::elapsedRealtime,
            this
        );
        watch = network.watch(made::networkChanged);
        return made;
    }

    @Override
    public void load() {
        counter = new CommandCounter(getContext());
        sessions = parts.sessions(this);
    }

    // --- the page ---------------------------------------------------------------------------------

    @PluginMethod
    public void info(PluginCall call) {
        if (refused(call)) {
            return;
        }
        JSArray families = new JSArray();
        for (TvFamily family : sessions.families()) {
            JSArray features = new JSArray();
            for (Feature feature : family.features()) {
                features.put(feature.label);
            }
            families.put(new JSObject().put("id", family.id()).put("features", features));
        }
        call.resolve(
            new JSObject()
                .put("version", VERSION)
                .put("build", build())
                .put("families", families)
                .put("needsPermission", needsPermission())
                .put("commandsToday", counter.count())
        );
    }

    /** The {@code versionCode}: two builds of the app may have the same version name. */
    private long build() {
        Context context = getContext();
        try {
            return PackageInfoCompat.getLongVersionCode(
                context.getPackageManager().getPackageInfo(context.getPackageName(), 0)
            );
        } catch (PackageManager.NameNotFoundException e) {
            throw new IllegalStateException(e);
        }
    }

    @PluginMethod
    public void list(PluginCall call) {
        if (refused(call)) {
            return;
        }
        JSArray tvs = new JSArray();
        try {
            for (TvSessions.Listed listed : sessions.list()) {
                tvs.put(shape(listed.status(), TvPluginCalls.shape(listed.tv())));
            }
        } catch (TvError e) {
            reject(call, e.code);
            return;
        }
        call.resolve(new JSObject().put("tvs", tvs));
    }

    /**
     * Only the hash of what tells this TV from the others in {@code account}: the same on every phone of the account.
     * {@code no_identity}: the TV did not tell it, or not yet.
     */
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
        answer(call, sessions.accountHash(call.getString("id"), account), hash -> new JSObject().put("hash", hash));
    }

    @PluginMethod
    public void discover(PluginCall call) {
        if (refused(call)) {
            return;
        }
        if (needsPermission()) {
            explainPermission(call);
            return;
        }
        answer(call, sessions.discover(call.getString("family")), found -> {
            JSArray tvs = new JSArray();
            for (FoundTv tv : found) {
                tvs.put(TvPluginCalls.shape(tv));
            }
            return new JSObject().put("tvs", tvs);
        });
    }

    /** {@code of}: the id of the pairing being renewed. A TV that says it is another one answers {@code another_tv}. */
    @PluginMethod
    public void pairStart(PluginCall call) {
        if (refusedOffline(call)) {
            return;
        }
        answer(call, sessions.pairStart(call.getString("id"), call.getString("of")), method ->
            new JSObject().put("method", method.name().toLowerCase(Locale.ROOT))
        );
    }

    /** {@code retry} (default false): a mistyped code keeps the pairing open, and answers {@code code_mismatch}. */
    @PluginMethod
    public void pairFinish(PluginCall call) {
        if (refusedOffline(call)) {
            return;
        }
        String code = call.getString("code");
        if (!TvRules.isCode(code)) {
            reject(call, TvError.INVALID);
            return;
        }
        boolean retry = Boolean.TRUE.equals(call.getBoolean("retry", false));
        answer(
            call,
            sessions.pairFinish(call.getString("id"), code, retry),
            tv -> new JSObject().put("tv", TvPluginCalls.shape(tv))
        );
    }

    @PluginMethod
    public void pairCancel(PluginCall call) {
        if (refused(call)) {
            return;
        }
        sessions.pairCancel(call.getString("id"));
        call.resolve();
    }

    /** {@code power} (default false): the person asked to turn the TV on, and not only to open the remote. */
    @PluginMethod
    public void wake(PluginCall call) {
        if (refused(call)) {
            return;
        }
        TimeLeft left = sessions.wakeTime();
        if (needsPermission()) {
            if (askedOnWake) {
                reject(call, TvError.PERMISSION);
            } else {
                askedOnWake = true;
                waitingWake = left;
                explainPermission(call);
            }
            return;
        }
        wake(call, left);
    }

    /** {@code left}: the time of the request, {@code null} when it was lost while the permission was asked. */
    private void wake(PluginCall call, TimeLeft left) {
        boolean power = Boolean.TRUE.equals(call.getBoolean("power", false));
        if (power && (left == null || left.ended())) {
            reject(call, TvError.EXPIRED);
            return;
        }
        answer(call, sessions.wake(call.getString("id"), power, left), status -> shape(status, new JSObject()));
    }

    /** {@code direction} (default SHORT) and {@code maxAgeMs}, which can only shorten the limit of the app. */
    @PluginMethod
    public void key(PluginCall call) {
        if (refusedOffline(call)) {
            return;
        }
        String key = call.getString("key");
        TvLink.Direction direction = direction(call.getString("direction", "SHORT"));
        Integer age = call.getInt("maxAgeMs");
        if (key == null || !TvRules.KEYS.contains(key) || direction == null || (age != null && age <= 0)) {
            reject(call, TvError.INVALID);
            return;
        }
        command(call, sessions.key(call.getString("id"), key, direction, age == null ? limits.keyMaxAgeMs : age));
    }

    private static TvLink.Direction direction(String name) {
        for (TvLink.Direction direction : TvLink.Direction.values()) {
            if (direction.name().equals(name)) {
                return direction;
            }
        }
        return null;
    }

    @PluginMethod
    public void text(PluginCall call) {
        if (refusedOffline(call)) {
            return;
        }
        String text = call.getString("text");
        if (!TvRules.isText(text, limits.textMax)) {
            reject(call, TvError.INVALID);
            return;
        }
        command(call, sessions.text(call.getString("id"), text));
    }

    /** One of {@code link}, with a scheme of the list, or {@code app}, an id of the TV's own list. */
    @PluginMethod
    public void launch(PluginCall call) {
        if (refusedOffline(call)) {
            return;
        }
        String link = call.getString("link");
        String app = call.getString("app");
        if ((link == null) == (app == null) || (link != null && !TvRules.isLink(link))) {
            reject(call, TvError.INVALID);
            return;
        }
        String id = call.getString("id");
        command(call, link != null ? sessions.launch(id, link) : sessions.launchApp(id, app));
    }

    @PluginMethod
    public void apps(PluginCall call) {
        if (refusedOffline(call)) {
            return;
        }
        answer(call, sessions.apps(call.getString("id")), list -> {
            JSArray apps = new JSArray();
            for (TvApp app : list) {
                apps.put(new JSObject().put("id", app.id()).put("name", app.name()));
            }
            return new JSObject().put("apps", apps);
        });
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        if (refusedOffline(call)) {
            return;
        }
        String screen = call.getString("screen");
        if (screen == null || !TvRules.SETTINGS.contains(screen)) {
            reject(call, TvError.INVALID);
            return;
        }
        command(call, sessions.openSettings(call.getString("id"), screen));
    }

    /** The inputs the TV says it has; {@code current} only when it tells which one is on the screen. */
    @PluginMethod
    public void inputs(PluginCall call) {
        if (refusedOffline(call)) {
            return;
        }
        answer(call, sessions.inputs(call.getString("id")), listed -> {
            JSArray inputs = new JSArray();
            for (TvInput input : listed.inputs()) {
                inputs.put(
                    new JSObject()
                        .put("id", input.id())
                        .put("kind", input.kind())
                        .put("number", input.number())
                        .put("name", input.name())
                );
            }
            return new JSObject().put("inputs", inputs).put("current", listed.current());
        });
    }

    /** {@code input}: an id of that list. */
    @PluginMethod
    public void selectInput(PluginCall call) {
        if (refusedOffline(call)) {
            return;
        }
        String input = call.getString("input");
        if (input == null) {
            reject(call, TvError.INVALID);
            return;
        }
        command(call, sessions.selectInput(call.getString("id"), input));
    }

    /**
     * The person asked the TV to accept this phone for apps, settings and the start of its remote service. The TV may show a
     * notice ({@code adb: pending} in the state); this ends when it is answered, at the latest after its waiting time.
     */
    @PluginMethod
    public void allowAdb(PluginCall call) {
        if (refusedOffline(call)) {
            return;
        }
        answer(call, sessions.allowAdb(call.getString("id")), done -> new JSObject());
    }

    /** The person left the page that asked. */
    @PluginMethod
    public void cancelAdb(PluginCall call) {
        if (refused(call)) {
            return;
        }
        sessions.cancelAdb(call.getString("id"));
        call.resolve();
    }

    /** {@code closeApps} (default false): the person lets this TV have its background apps closed. */
    @PluginMethod
    public void cleanup(PluginCall call) {
        if (refusedOffline(call)) {
            return;
        }
        counter.add();
        boolean closeApps = Boolean.TRUE.equals(call.getBoolean("closeApps", false));
        answer(call, sessions.aside(call.getString("id"), tv -> tools.cleanup(tv, closeApps)), ToolCalls::shape);
    }

    /**
     * The one the page starts by itself, so it does not count as a command: asks the open apps but {@code front} for memory
     * back when the TV has less than {@code belowMb} free.
     */
    @PluginMethod
    public void cleanupLight(PluginCall call) {
        if (refusedOffline(call)) {
            return;
        }
        Integer belowMb = call.getInt("belowMb");
        String front = call.getString("front");
        if (belowMb == null || belowMb < LIGHT_MIN_MB || belowMb > LIGHT_MAX_MB || front == null || !AdbTvs.isPackage(front)) {
            reject(call, TvError.INVALID);
            return;
        }
        answer(call, sessions.aside(call.getString("id"), tv -> tools.cleanupLight(tv, belowMb, front)), ToolCalls::shape);
    }

    /** One {@code action} of {@link LivreRequest.Action} and its options; answers with the state of the TV after it. */
    @PluginMethod
    public void livre(PluginCall call) {
        if (refusedOffline(call)) {
            return;
        }
        LivreRequest request;
        try {
            request = ToolCalls.livre(call);
        } catch (TvError e) {
            reject(call, e.code);
            return;
        }
        counter.add();
        answer(call, sessions.aside(call.getString("id"), tv -> tools.livre(tv, request)), ToolCalls::shape);
    }

    @PluginMethod
    public void powerOff(PluginCall call) {
        if (refusedOffline(call)) {
            return;
        }
        counter.add();
        answer(call, sessions.powerOff(call.getString("id")), outcome -> new JSObject().put("outcome", outcome));
    }

    @PluginMethod
    public void forget(PluginCall call) {
        if (refused(call)) {
            return;
        }
        answer(call, sessions.forget(call.getString("id")), done -> new JSObject());
    }

    /**
     * Seals to one PC the permission that the TV {@code id} gave to this phone: {@code sealed}, which only that PC opens, and only
     * for this delivery. The person types the code of the PC in a window of the app, which the page neither fills nor reads.
     * The window has the name that this phone keeps for the TV. {@code tvId}: the one of the API. The network is not used. A
     * second call cancels the first.
     */
    @PluginMethod
    public void givePermission(PluginCall call) {
        if (refused(call)) {
            return;
        }
        CodeWindow.Request window = codeWindow.next();
        // After next(), so that a screen that is left from here on ends this request.
        if (screensLeft.get() != screensLeftInQueue) {
            reject(call, TvError.CANCELLED);
            return;
        }
        KeySeal seal;
        try {
            seal = new KeySeal(
                ACCESS,
                call.getString("agentId"),
                call.getString("tvId"),
                call.getString("transferId"),
                call.getString("publicKey")
            );
        } catch (TvError e) {
            reject(call, e.code);
            return;
        }
        answer(call, sessions.givePermission(call.getString("id"), seal, window), sealed -> new JSObject().put("sealed", sealed));
    }

    @Override
    @PluginMethod(returnType = PluginMethod.RETURN_NONE)
    public void addListener(PluginCall call) {
        if (!refused(call)) {
            super.addListener(call);
            if (ACCEPTANCE_EVENT.equals(call.getString("eventName"))) {
                stack = TvStack.of(getContext());
                stack.listenForAccepts(this);
            }
        }
    }

    @Override
    @PluginMethod
    public void checkPermissions(PluginCall call) {
        if (!refused(call)) {
            super.checkPermissions(call);
        }
    }

    /** The permission is only asked by a search or by the remote, after the explanation. */
    @Override
    @PluginMethod
    public void requestPermissions(PluginCall call) {
        if (!refused(call)) {
            reject(call, TvError.UNSUPPORTED);
        }
    }

    // --- answers ----------------------------------------------------------------------------------

    private boolean refused(PluginCall call) {
        if (isOriginBound(getBridge())) {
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

    private void command(PluginCall call, CompletableFuture<Void> work) {
        counter.add();
        answer(call, work, done -> new JSObject());
    }

    private JSObject shape(TvStatus status, JSObject into) {
        return into
            .put("reachable", status.reachable)
            .put("needsPairing", status.needsPairing)
            .put("needsPermission", needsPermission())
            .put("power", status.state.power())
            .put("mode", status.mode)
            .put("turnOn", status.turnOn)
            .put("app", status.state.app())
            .put("volume", status.state.volume())
            .put("adb", status.adb);
    }

    // --- events -----------------------------------------------------------------------------------

    @Override
    public void state(String id, TvStatus status) {
        emit(STATE_EVENT, shape(status, new JSObject().put("id", id)));
    }

    @Override
    public void pairing(String foundId, String phase, PairedTv tv, String error) {
        JSObject event = new JSObject().put("id", foundId).put("phase", phase).put("error", error);
        emit(PAIRING_EVENT, tv == null ? event : event.put("tv", TvPluginCalls.shape(tv)));
    }

    @Override
    public void found(FoundTv tv) {
        emit(FOUND_EVENT, TvPluginCalls.shape(tv));
    }

    @Override
    public void acceptance(String id, String phase) {
        emit(ACCEPTANCE_EVENT, new JSObject().put("id", id).put("phase", phase));
    }

    private void emit(String event, JSObject data) {
        Bridge bridge = getBridge();
        if (bridge != null && isOriginBound(bridge)) {
            bridge.executeOnMainThread(() -> notifyListeners(event, data));
        }
    }

    // --- permission -------------------------------------------------------------------------------

    private boolean needsPermission() {
        return parts.asksPermission() && getPermissionState(LOCAL_NETWORK) != PermissionState.GRANTED;
    }

    /** One line of why, before the question of Android. */
    private void explainPermission(PluginCall call) {
        getActivity().runOnUiThread(() ->
            new AlertDialog.Builder(getActivity())
                .setMessage(R.string.tv_permission_why)
                .setPositiveButton(R.string.tv_permission_continue, (dialog, button) ->
                    requestPermissionForAlias(LOCAL_NETWORK, call, "permissionAnswered")
                )
                .setNegativeButton(R.string.tv_permission_not_now, (dialog, button) -> reject(call, TvError.PERMISSION))
                .setOnCancelListener(dialog -> reject(call, TvError.PERMISSION))
                .show()
        );
    }

    @PermissionCallback
    private void permissionAnswered(PluginCall call) {
        if (needsPermission()) {
            reject(call, TvError.PERMISSION);
        } else if ("discover".equals(call.getMethodName())) {
            discover(call);
        } else {
            TimeLeft left = waitingWake;
            waitingWake = null;
            wake(call, left);
        }
    }

    // --- life of the page and of the app ------------------------------------------------------------

    /** The site shows another of its screens without loading a document. On the main thread. */
    public static void screenChanged(Bridge bridge) {
        PluginHandle handle = bridge.getPlugin(NAME);
        if (handle != null) {
            ((UniOverTv) handle.getInstance()).leaveScreen();
        }
    }

    private void leaveScreen() {
        int left = screensLeft.incrementAndGet();
        codeWindow.cancel();
        execute(() -> screensLeftInQueue = left);
    }

    // Capacitor calls it when the WebView starts another page, a reload included.
    @Override
    public void removeAllListeners() {
        super.removeAllListeners();
        leaveScreen();
        if (sessions != null) {
            sessions.cancelPending();
        }
    }

    @Override
    protected void handleOnStart() {
        sessions.setVisible(true);
    }

    @Override
    protected void handleOnStop() {
        sessions.setVisible(false);
        codeWindow.cancel();
    }

    @Override
    protected void handleOnDestroy() {
        if (watch != null) {
            watch.stop();
        }
        if (stack != null) stack.leave(screen, this);
        sessions.close();
    }
}
