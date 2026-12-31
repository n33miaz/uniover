package br.uniover.app.tv.adb;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TvApp;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvInput;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvQuestion;
import java.net.InetAddress;
import java.net.Socket;
import java.net.UnknownHostException;
import java.security.GeneralSecurityException;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.BooleanSupplier;
import java.util.function.LongSupplier;

/**
 * What the debugging port adds to an Android TV that is already paired: its apps, its settings screens, the volume it does not
 * push and the start of its remote service. Every operation is a fixed command, on a short connection of its own.
 *
 * The TV accepts this phone only after the person asks ({@link #ask}). The serial read at that moment stays with the TV: it
 * means that the permission was proved, and every connection compares it before any other command. A TV that refuses the key
 * loses it, and nothing connects again until the next request.
 *
 * Android 11 and newer drop a permission that is not used for 7 days. {@link #keepForGood} turns that off, after the request
 * and, for a TV accepted before, after the answer of its next command.
 */
public final class AdbTvs {

    /** The serial of the TV that accepted this phone, in {@link PairedTv#data}. */
    static final String SERIAL = "adbSerial";
    /** Set when the TV keeps a permission that is not used. It leaves together with {@link #SERIAL}. */
    static final String LASTING = "adbLasting";
    /** How many times the TV answered that it does not, and when it last did. */
    private static final String LASTING_REFUSALS = "adbLastingRefusals";
    private static final String LASTING_REFUSED_AT = "adbLastingRefusedAt";
    private static final int PORT = 5555;
    /** The limits of the agent: after these answers of a TV that does not take the setting, one try per interval. */
    static final int LASTING_TRIES = 3;
    static final long LASTING_RETRY_MS = 24 * 60 * 60 * 1_000L;
    /**
     * A TV lets the connection in as soon as the person accepts, and writes the key on its disk on its own. These are the
     * times the agent gives to a connection that is still settling.
     */
    private static final long KEPT_WAIT_MS = 3_000;
    private static final long KEPT_PROBE_MS = 500;
    private static final String READ_SERIAL = "getprop ro.serialno";
    /** In milliseconds; zero means that the permission does not end (AOSP, {@code AdbDebuggingManager}). */
    private static final String UNUSED_TIME = "adb_allowed_connection_time";
    private static final String KEEP = "settings put global " + UNUSED_TIME + " 0";
    private static final String READ_KEPT = "settings get global " + UNUSED_TIME;
    private static final String QUERY =
        "cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.";
    private static final String REMOTE_SERVICE = "com.google.android.tv.remote.service";
    /** Keeps the system from stopping the service to free memory, then starts it. */
    private static final List<String> RESTART = List.of(
        "dumpsys deviceidle whitelist +" + REMOTE_SERVICE,
        "cmd appops set " + REMOTE_SERVICE + " RUN_ANY_IN_BACKGROUND allow",
        "am set-standby-bucket " + REMOTE_SERVICE + " active",
        "am start-foreground-service -a com.android.athome.START_SERVICE -n " + REMOTE_SERVICE + "/.RemoteService"
    );
    private static final Map<String, String> SETTINGS = Map.of(
        "WIFI",
        "android.settings.WIFI_SETTINGS",
        "SETTINGS",
        "android.settings.SETTINGS"
    );

    /** What {@code TvContract.buildChannelUriForPassthroughInput} makes; the id goes encoded. */
    private static final String PASSTHROUGH = "content://android.media.tv/passthrough/";

    private record Rest(int tries, long startedAt, long until) {}

    private final Dialer dialer;
    private final AdbKey.Source key;
    private final PairedTvs tvs;
    private final TvLimits limits;
    private final LongSupplier clock;
    private final int port;
    /** One command at a time: a TV has little memory. */
    final ReentrantLock turn = new ReentrantLock();
    /** By TV, the activity that opens each app of its last list. */
    private final Map<String, Map<String, String>> activities = new ConcurrentHashMap<>();
    private final Map<String, Rest> rests = new ConcurrentHashMap<>();

    public static AdbTvs create(Dialer dialer, PairedTvs tvs, TvLimits limits, LongSupplier clock) {
        return new AdbTvs(dialer, new KeystoreAdbKey(), tvs, limits, clock, PORT);
    }

    AdbTvs(Dialer dialer, AdbKey.Source key, PairedTvs tvs, TvLimits limits, LongSupplier clock, int port) {
        this.dialer = dialer;
        this.key = key;
        this.tvs = tvs;
        this.limits = limits;
        this.clock = clock;
        this.port = port;
    }

    /** The TV accepted this phone and, as far as is known, still does. */
    public static boolean allowed(PairedTv tv) {
        return tv != null && tv.data().containsKey(SERIAL);
    }

    /** The same, for the TV as it is in the list now. */
    public boolean isAllowed(PairedTv tv) {
        try {
            return allowed(tvs.get(tv.id()));
        } catch (TvError e) {
            return false;
        }
    }

    public static boolean isPackage(String name) {
        return AdbText.isPackage(name);
    }

    // --- the permission -------------------------------------------------------------------------

    /**
     * The person asked: a TV that does not know the key shows its notice. {@code session} tells if the remote session, which
     * proves the certificate of the paired TV at this same address, is open: that ties the serial to the paired TV.
     */
    public void ask(PairedTv tv, TvQuestion question, BooleanSupplier session) throws TvError {
        question.refuseCancelled();
        refuseWithout(session);
        connect(tv, question, TimeLeft.NO_LIMIT).close();
        long until = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(KEPT_WAIT_MS);
        while (true) {
            try {
                prove(tv, question, session);
                return;
            } catch (TvError e) {
                if (!TvError.ADB_UNAUTHORIZED.equals(e.code) || System.nanoTime() > until) {
                    throw e;
                }
            }
            AdbTools.pause(KEPT_PROBE_MS);
            question.refuseCancelled();
        }
    }

    /** A TV may accept for one time only: a new connection, by the signature alone, proves that it kept the key. */
    private void prove(PairedTv tv, TvQuestion question, BooleanSupplier session) throws TvError {
        turn.lock();
        try (AdbWire wire = connect(tv, null, TimeLeft.NO_LIMIT)) {
            String serial = AdbText.serial(wire.shell(READ_SERIAL));
            if (serial == null) {
                throw new TvError(TvError.UNSUPPORTED);
            }
            String mac = readMac(wire, tv);
            question.refuseCancelled();
            refuseWithout(session);
            if (!tvs.change(tv.id(), now -> accepted(mac == null ? now : now.withMac(mac), serial))) {
                throw new TvError(TvError.UNKNOWN_TV);
            }
            keepForGood(wire, tv.id(), serial);
        } finally {
            turn.unlock();
        }
    }

    /** Another device does not inherit what was done to the last one. */
    private static PairedTv accepted(PairedTv tv, String serial) {
        return (serial.equals(tv.data().get(SERIAL)) ? tv : withoutPermission(tv)).with(SERIAL, serial);
    }

    private static PairedTv withoutPermission(PairedTv tv) {
        return tv.without(SERIAL).without(LASTING).without(LASTING_REFUSALS).without(LASTING_REFUSED_AT);
    }

    /**
     * Asks a TV whose serial was compared to keep the permission even when it is not used. Both commands share the time of
     * one. No failure leaves here, and one of the connection is not an answer of the TV: the next command tries again.
     */
    private void keepForGood(AdbWire wire, String id, String serial) {
        turn.lock();
        try {
            try {
                PairedTv tv = tvs.get(id);
                if (tv == null || !serial.equals(tv.data().get(SERIAL)) || !lastingPending(tv)) {
                    return;
                }
                long until = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(limits.adbCommandMs);
                wire.shell(KEEP);
                long left = TimeUnit.NANOSECONDS.toMillis(until - System.nanoTime());
                List<String> kept = ToolText.lines(wire.shell(READ_KEPT, Math.max(left, 0)));
                boolean lasting = !kept.isEmpty() && kept.get(0).equals("0");
                tvs.change(id, now -> {
                    if (!serial.equals(now.data().get(SERIAL))) {
                        return now;
                    }
                    return lasting
                        ? now.without(LASTING_REFUSALS).without(LASTING_REFUSED_AT).with(LASTING, "true")
                        : now
                            .with(LASTING_REFUSALS, String.valueOf(number(now, LASTING_REFUSALS) + 1))
                            .with(LASTING_REFUSED_AT, String.valueOf(clock.getAsLong()));
                });
            } catch (TvError e) {
                // What the person asked is done.
            }
        } finally {
            turn.unlock();
        }
    }

    private boolean lastingPending(PairedTv tv) {
        if (tv.data().containsKey(LASTING)) {
            return false;
        }
        // The clock starts again with the phone: one that went back does not hold the next try.
        long rested = clock.getAsLong() - number(tv, LASTING_REFUSED_AT);
        return number(tv, LASTING_REFUSALS) < LASTING_TRIES || rested < 0 || rested >= LASTING_RETRY_MS;
    }

    private static long number(PairedTv tv, String key) {
        return Long.parseLong(tv.data().getOrDefault(key, "0"));
    }

    private static void refuseWithout(BooleanSupplier session) throws TvError {
        if (!session.getAsBoolean()) {
            throw new TvError(TvError.UNREACHABLE);
        }
    }

    /** Only the wake packet needs it: a TV that does not tell it keeps the one of its certificate. */
    private static String readMac(AdbWire wire, PairedTv tv) {
        try {
            return AdbText.mac(wire.shell("ip addr"), tv.address());
        } catch (TvError e) {
            return null;
        }
    }

    private AdbWire connect(PairedTv tv, TvQuestion question, TimeLeft left) throws TvError {
        try {
            AdbKey own = key.get();
            Socket socket = dialer.open(InetAddress.getByName(tv.address()), port, left.toConnect(limits.adbConnectMs));
            if (question != null) {
                question.use(socket);
            }
            return AdbWire.connect(socket, own, question, limits, left);
        } catch (GeneralSecurityException | UnknownHostException e) {
            throw new TvError(TvError.FAILED);
        } catch (TvError e) {
            throw TvError.UNREACHABLE.equals(e.code) ? new TvError(TvError.ADB_UNREACHABLE) : e;
        }
    }

    AdbWire enter(PairedTv tv) throws TvError {
        return enter(tv, TimeLeft.NO_LIMIT);
    }

    /** A connection to the TV that gave the permission, and to no other. All that is done on it ends with {@code left}. */
    private AdbWire enter(PairedTv tv, TimeLeft left) throws TvError {
        PairedTv now = tvs.get(tv.id());
        if (!allowed(now)) {
            throw new TvError(TvError.ADB_UNAUTHORIZED);
        }
        AdbWire wire;
        try {
            wire = connect(now, null, left);
        } catch (TvError e) {
            if (TvError.ADB_UNAUTHORIZED.equals(e.code)) {
                tvs.change(tv.id(), AdbTvs::withoutPermission);
            }
            throw e;
        }
        String serial = now.data().get(SERIAL);
        if (serial.equals(AdbText.serial(wire.shell(READ_SERIAL)))) {
            // At the end, so that the command of the person neither waits for it nor loses the connection by it.
            wire.beforeClose(() -> keepForGood(wire, tv.id(), serial));
            return wire;
        }
        wire.close();
        throw new TvError(TvError.ADB_UNREACHABLE);
    }

    /** For a task of several commands: one connection for all of them, and the turn only during each one. */
    AdbShell shell(PairedTv tv) {
        return new AdbShell(this, tv, limits);
    }

    // --- commands -------------------------------------------------------------------------------

    public List<TvApp> apps(PairedTv tv) throws TvError {
        turn.lock();
        try (AdbWire wire = enter(tv)) {
            Map<String, String> found = readActivities(wire, tv);
            return AppNames.describe(found.keySet(), readOwn(wire));
        } finally {
            turn.unlock();
        }
    }

    private Map<String, String> readActivities(AdbWire wire, PairedTv tv) throws TvError {
        Map<String, String> found = AdbText.launchable(wire.shell(QUERY + "LEANBACK_LAUNCHER"));
        if (found.isEmpty()) {
            found = AdbText.launchable(wire.shell(QUERY + "LAUNCHER"));
        }
        activities.put(tv.id(), found);
        return found;
    }

    /** Only the order of the list depends on it. */
    private static List<String> readOwn(AdbWire wire) {
        try {
            return AdbText.packages(wire.shell("pm list packages -3"));
        } catch (TvError e) {
            return List.of();
        }
    }

    public void launch(PairedTv tv, String app) throws TvError {
        if (!AdbText.isPackage(app)) {
            throw new TvError(TvError.INVALID);
        }
        turn.lock();
        try (AdbWire wire = enter(tv)) {
            Map<String, String> known = activities.get(tv.id());
            if (known == null || !known.containsKey(app)) {
                known = readActivities(wire, tv);
            }
            String activity = known.get(app);
            if (
                activity != null &&
                AdbText.isActivity(activity) &&
                AdbText.started(act(wire, "am start -n '" + app + "/" + activity + "'"))
            ) {
                return;
            }
            // The TV said no, or the activity is not known: its default launcher.
            if (!AdbText.injected(act(wire, "monkey -p '" + app + "' -c android.intent.category.LAUNCHER 1"))) {
                throw new TvError(TvError.FAILED);
            }
        } finally {
            turn.unlock();
        }
    }

    public void openSettings(PairedTv tv, String screen) throws TvError {
        String action = screen == null ? null : SETTINGS.get(screen);
        if (action == null) {
            throw new TvError(TvError.INVALID);
        }
        turn.lock();
        try (AdbWire wire = enter(tv)) {
            if (!AdbText.started(act(wire, "am start -a " + action))) {
                throw new TvError(TvError.FAILED);
            }
        } finally {
            turn.unlock();
        }
    }

    public TvInput.Listed inputs(PairedTv tv) throws TvError {
        turn.lock();
        try (AdbWire wire = enter(tv)) {
            return new TvInput.Listed(InputText.read(wire.shell(InputText.COMMAND)), null);
        } finally {
            turn.unlock();
        }
    }

    public void selectInput(PairedTv tv, String id) throws TvError {
        turn.lock();
        try (AdbWire wire = enter(tv)) {
            TvInput input = new TvInput.Listed(InputText.read(wire.shell(InputText.COMMAND)), null).find(id);
            // A tuner is not a passthrough input: the key of the live TV opens it.
            boolean done = input.kind().equals("antenna")
                ? AdbText.succeeded(act(wire, "input keyevent KEYCODE_TV"))
                : AdbText.started(
                    act(wire, "am start -a android.intent.action.VIEW -d '" + PASSTHROUGH + InputText.encode(id) + "'")
                );
            if (!done) {
                throw new TvError(TvError.FAILED);
            }
        } finally {
            turn.unlock();
        }
    }

    /** A command that changes what is on the screen: without its answer nobody knows if it ran. */
    private static String act(AdbWire wire, String command) throws TvError {
        try {
            return wire.shell(command);
        } catch (TvError e) {
            throw new TvError(TvError.UNCERTAIN);
        }
    }

    /** In percent; {@code null} when the TV does not tell it. */
    public Integer volume(PairedTv tv) throws TvError {
        turn.lock();
        try (AdbWire wire = enter(tv)) {
            Integer volume = AdbText.sessionVolume(wire.shell("cmd media_session volume --stream 3 --get"));
            return volume != null ? volume : AdbText.musicVolume(wire.shell("dumpsys audio"));
        } finally {
            turn.unlock();
        }
    }

    // --- the remote service ---------------------------------------------------------------------

    /**
     * Starts the remote service of a TV whose remote port refuses connections. {@code false}: nothing was tried, because the
     * TV did not give the permission, the last start is too recent, {@code left} is less than it may take or another command
     * has the turn until then. Nothing of it goes on after {@code left}.
     */
    public boolean restartRemote(PairedTv tv, TimeLeft left) throws TvError {
        if (!turnWithin(left)) {
            return false;
        }
        try {
            if (left.ms() < limits.restartMs) {
                return false;
            }
            Rest last = rests.get(tv.id());
            long now = clock.getAsLong();
            if (!isAllowed(tv) || (last != null && now < last.until())) {
                return false;
            }
            int tries = last == null ? 0 : last.tries();
            long rest = limits.restartRestMs[Math.min(tries, limits.restartRestMs.length - 1)];
            rests.put(tv.id(), new Rest(tries + 1, now, now + rest));
            try (AdbWire wire = enter(tv, left)) {
                for (String command : RESTART) {
                    if (left.ended() || Thread.currentThread().isInterrupted()) {
                        return false;
                    }
                    wire.shell(command);
                }
            }
            return true;
        } finally {
            turn.unlock();
        }
    }

    /** Waits for the turn only while a start would still fit in {@code left} after it. */
    private boolean turnWithin(TimeLeft left) {
        long wait = left.ms() - limits.restartMs;
        try {
            return wait >= 0 && turn.tryLock(wait, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        }
    }

    /** The remote session opened: the next start waits only the shortest rest. */
    public void remoteOpened(PairedTv tv) {
        rests.computeIfPresent(tv.id(), (id, last) ->
            new Rest(0, last.startedAt(), last.startedAt() + limits.restartRestMs[0])
        );
    }

    public void forget(PairedTv tv) {
        activities.remove(tv.id());
        rests.remove(tv.id());
    }
}
