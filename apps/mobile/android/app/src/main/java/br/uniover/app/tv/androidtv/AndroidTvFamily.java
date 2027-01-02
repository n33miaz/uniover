package br.uniover.app.tv.androidtv;

import android.os.SystemClock;
import br.uniover.app.tv.adb.AdbTvs;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.Feature;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PortSweep;
import br.uniover.app.tv.core.ServiceBrowser;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvFamily;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvLook;
import br.uniover.app.tv.core.TvPairing;
import br.uniover.app.tv.core.TvSearch;
import br.uniover.app.tv.core.TvState;
import br.uniover.app.tv.core.Vault;
import java.io.File;
import java.net.InetAddress;
import java.net.Socket;
import java.net.UnknownHostException;
import java.security.GeneralSecurityException;
import java.security.cert.X509Certificate;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.LongSupplier;
import javax.net.ssl.SSLSocket;

/** Android TV and Google TV by their remote service, version 2: TLS on two ports, with a certificate of this phone. */
public final class AndroidTvFamily implements TvFamily {

    static final String ID = "android";
    /** The name the TV shows and keeps for this phone. */
    static final String CLIENT_NAME = "UniOver Phone";
    static final int KEY_BITS = 2048;
    private static final String KEY_WRAPPED = "wrapped";
    private static final String SERVICE = "_androidtvremote2._tcp";

    private final Dialer dialer;
    private final TlsIdentity.Source identity;
    private final ServiceBrowser browser;
    private final TvLimits limits;
    private final Ports ports;
    private final AdbTvs adb;
    private final LongSupplier clock;
    private final Map<String, TvMemory> memories = new ConcurrentHashMap<>();

    /** {@code keyMode}: {@code keystore}, or {@code wrapped} for a software key encrypted in {@code folder}. */
    public static AndroidTvFamily create(
        String keyMode,
        File folder,
        Vault vault,
        Dialer dialer,
        ServiceBrowser browser,
        TvLimits limits,
        AdbTvs adb
    ) {
        TlsIdentity.Source identity = KEY_WRAPPED.equals(keyMode)
            ? new WrappedIdentity(new File(folder, "tv-android-key"), vault)
            : new KeystoreIdentity();
        return new AndroidTvFamily(dialer, identity, browser, limits, Ports.DEFAULT, adb, SystemClock::elapsedRealtime);
    }

    AndroidTvFamily(
        Dialer dialer,
        TlsIdentity.Source identity,
        ServiceBrowser browser,
        TvLimits limits,
        Ports ports,
        AdbTvs adb,
        LongSupplier clock
    ) {
        this.dialer = dialer;
        this.identity = identity;
        this.browser = browser;
        this.limits = limits;
        this.ports = ports;
        this.adb = adb;
        this.clock = clock;
    }

    @Override
    public String id() {
        return ID;
    }

    @Override
    public Set<Feature> features() {
        return Set.of(Feature.KEY, Feature.TEXT, Feature.LAUNCH, Feature.POWER_OFF, Feature.WAKE);
    }

    @Override
    public void discover(TvSearch search) {
        Thread sweep = new Thread(() -> PortSweep.run(dialer, ports.remote(), limits, search), "tv-sweep");
        sweep.setDaemon(true);
        sweep.start();
        browser.browse(SERVICE, search);
        try {
            sweep.join();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    @Override
    public TvPairing pair(InetAddress address) throws TvError {
        Socket plain = dialer.open(address, ports.pairing(), limits.connectMs);
        try {
            return new CodePairing(PinnedTls.over(plain, identity, null, limits), plain, own(), limits);
        } catch (TvError e) {
            throw PinnedTls.CERTIFICATE_REFUSED.equals(e.code) ? new TvError(TvError.NOT_PAIRED) : e;
        }
    }

    @Override
    public TvLink open(PairedTv tv, TvLink.Listener listener, TimeLeft left) throws TvError {
        String certificate = tv.data().get(PairedTv.CERTIFICATE);
        if (certificate == null) {
            // Any device at that address would pass for the TV.
            throw new TvError(TvError.NOT_PAIRED);
        }
        InetAddress address;
        try {
            address = InetAddress.getByName(tv.address());
        } catch (UnknownHostException e) {
            throw new TvError(TvError.FAILED);
        }
        Socket plain = dial(tv, address, left);
        TvMemory memory = memories.computeIfAbsent(tv.id(), id -> new TvMemory(limits.textIdleMs, clock));
        RemoteLink link;
        try {
            link = remote(plain, certificate, tv, memory, listener, left);
        } catch (TvError e) {
            if (!PinnedTls.CERTIFICATE_REFUSED.equals(e.code)) {
                throw e;
            }
            throw new TvError(memory.refused() ? TvError.NOT_PAIRED : TvError.UNREACHABLE);
        }
        memory.accepted();
        adb.remoteOpened(tv);
        return link;
    }

    private RemoteLink remote(
        Socket plain, String certificate, PairedTv tv, TvMemory memory, TvLink.Listener listener, TimeLeft left
    ) throws TvError {
        SSLSocket socket = PinnedTls.over(plain, identity, certificate, limits, left);
        return new RemoteLink(socket, plain, tv, limits, memory, listener, adb, left);
    }

    /**
     * A TV that is on and refuses the remote port has its service stopped: it is started again, once, and waited for. Only a
     * request to turn the TV on has an end, and it already sent its packet: from here on, that end is uncertain.
     */
    private Socket dial(PairedTv tv, InetAddress address, TimeLeft left) throws TvError {
        long until = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(limits.restartMs);
        try {
            return dialer.open(address, ports.remote(), limits.connectMs, left);
        } catch (TvError e) {
            if (!e.refused) {
                throw e;
            }
            boolean restarted = restarted(tv, left);
            if (left.ended()) {
                throw new TvError(TvError.UNCERTAIN);
            }
            if (!restarted) {
                throw e;
            }
        }
        while (true) {
            try {
                return dialer.open(address, ports.remote(), limits.connectMs, left);
            } catch (TvError e) {
                if (left.ended()) {
                    throw new TvError(TvError.UNCERTAIN);
                }
                if (System.nanoTime() > until) {
                    throw e;
                }
            }
            try {
                left.rest(limits.restartProbeMs);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new TvError(TvError.UNREACHABLE);
            }
        }
    }

    /** On this thread: the debugging port waits, connects and runs only inside {@code left}, so nothing outlives it. */
    private boolean restarted(PairedTv tv, TimeLeft left) {
        try {
            return adb.restartRemote(tv, left);
        } catch (TvError e) {
            return false;
        }
    }

    @Override
    public boolean mayHaveMoved(PairedTv tv) {
        return mayHaveMoved(tv, TimeLeft.NO_LIMIT);
    }

    @Override
    public boolean mayHaveMoved(PairedTv tv, TimeLeft left) {
        return TvFamily.isGone(dialer, tv, ports.remote(), limits, left) || isAnotherAt(tv, left);
    }

    /** Its address shows another certificate: another TV, or this one after a factory reset, which no search finds. */
    @Override
    public boolean isAnotherAt(PairedTv tv, TimeLeft left) {
        try {
            Socket plain = dialer.open(InetAddress.getByName(tv.address()), ports.remote(), limits.connectMs, left);
            Dialer.closeQuietly(PinnedTls.over(plain, identity, identity(tv), limits, left));
            return false;
        } catch (TvError e) {
            return TvError.NOT_PAIRED.equals(e.code);
        } catch (UnknownHostException e) {
            return false;
        }
    }

    /**
     * The remote service tells the power as soon as a session starts, also in standby: a short session of its own reads it. It
     * leaves alone what the app remembers of this TV, and a stopped service is not started again.
     */
    @Override
    public TvLook look(PairedTv tv, TimeLeft left) {
        String certificate = tv.data().get(PairedTv.CERTIFICATE);
        Socket plain;
        try {
            if (certificate == null) {
                return TvLook.NOTHING;
            }
            plain = dialer.open(InetAddress.getByName(tv.address()), ports.remote(), limits.lookConnectMs, left);
        } catch (TvError e) {
            return e.refused ? TvLook.ANSWERS : TvLook.SILENT;
        } catch (UnknownHostException e) {
            return TvLook.NOTHING;
        }
        AtomicReference<String> power = new AtomicReference<>();
        TvLink.Listener reader = new TvLink.Listener() {
            @Override
            public void onState(TvState state) {
                power.set(state.power());
            }

            @Override
            public void onClosed(TvError why) {}
        };
        TvMemory apart = new TvMemory(limits.textIdleMs, clock);
        try (TvLink link = remote(plain, certificate, tv, apart, reader, left)) {
            return "on".equals(power.get()) ? TvLook.ON : TvLook.STANDBY;
        } catch (TvError e) {
            return TvError.NOT_PAIRED.equals(e.code) ? TvLook.NOTHING : TvLook.ANSWERS;
        }
    }

    @Override
    public boolean proves(PairedTv tv, InetAddress address) {
        return proves(tv, address, TimeLeft.NO_LIMIT);
    }

    @Override
    public boolean proves(PairedTv tv, InetAddress address, TimeLeft left) {
        String certificate = tv.data().get(PairedTv.CERTIFICATE);
        if (certificate == null) {
            return false;
        }
        try {
            Socket plain = dialer.open(address, ports.remote(), limits.connectMs, left);
            Dialer.closeQuietly(PinnedTls.over(plain, identity, certificate, limits, left));
            return true;
        } catch (TvError e) {
            return false;
        }
    }

    @Override
    public String adb(PairedTv tv) {
        return AdbTvs.allowed(tv) ? "granted" : "missing";
    }

    /** The certificate the TV made for itself and shows to every phone. */
    @Override
    public String identity(PairedTv tv) {
        return tv.data().get(PairedTv.CERTIFICATE);
    }

    @Override
    public boolean isApp(String id) {
        return AdbTvs.isPackage(id);
    }

    @Override
    public void forget(PairedTv tv) {
        memories.remove(tv.id());
        adb.forget(tv);
    }

    private X509Certificate own() throws TvError {
        try {
            return identity.get().certificate();
        } catch (GeneralSecurityException e) {
            throw new TvError(TvError.FAILED);
        }
    }
}
