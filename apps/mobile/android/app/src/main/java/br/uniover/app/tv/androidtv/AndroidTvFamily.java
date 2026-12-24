package br.uniover.app.tv.androidtv;

import br.uniover.app.tv.adb.AdbTvs;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.Feature;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PortSweep;
import br.uniover.app.tv.core.ServiceBrowser;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvFamily;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvPairing;
import br.uniover.app.tv.core.TvSearch;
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
    /** Outlives a connection: the field on the TV still has what was typed before it dropped. */
    private final Map<String, TextEntry> entries = new ConcurrentHashMap<>();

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
        return new AndroidTvFamily(dialer, identity, browser, limits, Ports.DEFAULT, adb);
    }

    AndroidTvFamily(
        Dialer dialer,
        TlsIdentity.Source identity,
        ServiceBrowser browser,
        TvLimits limits,
        Ports ports,
        AdbTvs adb
    ) {
        this.dialer = dialer;
        this.identity = identity;
        this.browser = browser;
        this.limits = limits;
        this.ports = ports;
        this.adb = adb;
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
        return new CodePairing(PinnedTls.over(plain, identity, null, limits), plain, own(), limits);
    }

    @Override
    public TvLink open(PairedTv tv, TvLink.Listener listener) throws TvError {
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
        Socket plain = dial(tv, address);
        SSLSocket socket = PinnedTls.over(plain, identity, certificate, limits);
        TextEntry entry = entries.computeIfAbsent(tv.id(), id -> new TextEntry(limits.textIdleMs, System::currentTimeMillis));
        RemoteLink link = new RemoteLink(socket, tv, limits, entry, listener, adb);
        adb.remoteOpened(tv);
        return link;
    }

    /** A TV that is on and refuses the remote port has its service stopped: it is started again, once, and waited for. */
    private Socket dial(PairedTv tv, InetAddress address) throws TvError {
        long until = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(limits.restartMs);
        try {
            return dialer.open(address, ports.remote(), limits.connectMs);
        } catch (TvError e) {
            if (!e.refused || !restarted(tv)) {
                throw e;
            }
        }
        while (true) {
            try {
                return dialer.open(address, ports.remote(), limits.connectMs);
            } catch (TvError e) {
                if (System.nanoTime() > until) {
                    throw e;
                }
            }
            try {
                Thread.sleep(limits.restartProbeMs);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new TvError(TvError.UNREACHABLE);
            }
        }
    }

    private boolean restarted(PairedTv tv) {
        try {
            return adb.restartRemote(tv);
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
        entries.remove(tv.id());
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
