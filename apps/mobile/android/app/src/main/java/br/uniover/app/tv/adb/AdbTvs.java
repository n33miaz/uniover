package br.uniover.app.tv.adb;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TvApp;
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
import java.util.function.BooleanSupplier;
import java.util.function.LongSupplier;

/**
 * What the debugging port adds to an Android TV that is already paired: its apps, its settings screens, the volume it does not
 * push and the start of its remote service. Every operation is a fixed command, on a short connection of its own.
 *
 * The TV accepts this phone only after the person asks ({@link #ask}). The serial read at that moment stays with the TV: it
 * means that the permission was proved, and every connection compares it before any other command. A TV that refuses the key
 * loses it, and nothing connects again until the next request.
 */
public final class AdbTvs {

    /** The serial of the TV that accepted this phone, in {@link PairedTv#data}. */
    static final String SERIAL = "adbSerial";
    private static final int PORT = 5555;
    /**
     * A TV lets the connection in as soon as the person accepts, and writes the key on its disk on its own. These are the
     * times the agent gives to a connection that is still settling.
     */
    private static final long KEPT_WAIT_MS = 3_000;
    private static final long KEPT_PROBE_MS = 500;
    private static final String READ_SERIAL = "getprop ro.serialno";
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
    final Object turn = new Object();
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
        connect(tv, question).close();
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
        synchronized (turn) {
            try (AdbWire wire = connect(tv, null)) {
                String serial = AdbText.serial(wire.shell(READ_SERIAL));
                if (serial == null) {
                    throw new TvError(TvError.UNSUPPORTED);
                }
                String mac = readMac(wire, tv);
                question.refuseCancelled();
                refuseWithout(session);
                if (!tvs.change(tv.id(), now -> (mac == null ? now : now.withMac(mac)).with(SERIAL, serial))) {
                    throw new TvError(TvError.UNKNOWN_TV);
                }
            }
        }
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

    private AdbWire connect(PairedTv tv, TvQuestion question) throws TvError {
        try {
            AdbKey own = key.get();
            Socket socket = dialer.open(InetAddress.getByName(tv.address()), port, limits.adbConnectMs);
            if (question != null) {
                question.use(socket);
            }
            return AdbWire.connect(socket, own, question, limits);
        } catch (GeneralSecurityException | UnknownHostException e) {
            throw new TvError(TvError.FAILED);
        } catch (TvError e) {
            throw TvError.UNREACHABLE.equals(e.code) ? new TvError(TvError.ADB_UNREACHABLE) : e;
        }
    }

    /** A connection to the TV that gave the permission, and to no other. */
    AdbWire enter(PairedTv tv) throws TvError {
        PairedTv now = tvs.get(tv.id());
        if (!allowed(now)) {
            throw new TvError(TvError.ADB_UNAUTHORIZED);
        }
        AdbWire wire;
        try {
            wire = connect(now, null);
        } catch (TvError e) {
            if (TvError.ADB_UNAUTHORIZED.equals(e.code)) {
                tvs.change(tv.id(), known -> known.without(SERIAL));
            }
            throw e;
        }
        if (now.data().get(SERIAL).equals(AdbText.serial(wire.shell(READ_SERIAL)))) {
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
        synchronized (turn) {
            try (AdbWire wire = enter(tv)) {
                Map<String, String> found = readActivities(wire, tv);
                return AppNames.describe(found.keySet(), readOwn(wire));
            }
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
        synchronized (turn) {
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
            }
        }
    }

    public void openSettings(PairedTv tv, String screen) throws TvError {
        String action = screen == null ? null : SETTINGS.get(screen);
        if (action == null) {
            throw new TvError(TvError.INVALID);
        }
        synchronized (turn) {
            try (AdbWire wire = enter(tv)) {
                if (!AdbText.started(act(wire, "am start -a " + action))) {
                    throw new TvError(TvError.FAILED);
                }
            }
        }
    }

    public TvInput.Listed inputs(PairedTv tv) throws TvError {
        synchronized (turn) {
            try (AdbWire wire = enter(tv)) {
                return new TvInput.Listed(InputText.read(wire.shell(InputText.COMMAND)), null);
            }
        }
    }

    public void selectInput(PairedTv tv, String id) throws TvError {
        synchronized (turn) {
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
            }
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
        synchronized (turn) {
            try (AdbWire wire = enter(tv)) {
                Integer volume = AdbText.sessionVolume(wire.shell("cmd media_session volume --stream 3 --get"));
                return volume != null ? volume : AdbText.musicVolume(wire.shell("dumpsys audio"));
            }
        }
    }

    // --- the remote service ---------------------------------------------------------------------

    /**
     * Starts the remote service of a TV whose remote port refuses connections. {@code false}: nothing was tried, because the
     * TV did not give the permission or the last start is too recent.
     */
    public boolean restartRemote(PairedTv tv) throws TvError {
        synchronized (turn) {
            Rest last = rests.get(tv.id());
            long now = clock.getAsLong();
            if (!isAllowed(tv) || (last != null && now < last.until())) {
                return false;
            }
            int tries = last == null ? 0 : last.tries();
            long rest = limits.restartRestMs[Math.min(tries, limits.restartRestMs.length - 1)];
            rests.put(tv.id(), new Rest(tries + 1, now, now + rest));
            try (AdbWire wire = enter(tv)) {
                for (String command : RESTART) {
                    wire.shell(command);
                }
            }
            return true;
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
