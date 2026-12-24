package br.uniover.app.tv.androidtv;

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
    /** Outlives a connection: the field on the TV still has what was typed before it dropped. */
    private final Map<String, TextEntry> entries = new ConcurrentHashMap<>();

    /** {@code keyMode}: {@code keystore}, or {@code wrapped} for a software key encrypted in {@code folder}. */
    public static AndroidTvFamily create(
        String keyMode,
        File folder,
        Vault vault,
        Dialer dialer,
        ServiceBrowser browser,
        TvLimits limits
    ) {
        TlsIdentity.Source identity = KEY_WRAPPED.equals(keyMode)
            ? new WrappedIdentity(new File(folder, "tv-android-key"), vault)
            : new KeystoreIdentity();
        return new AndroidTvFamily(dialer, identity, browser, limits, Ports.DEFAULT);
    }

    AndroidTvFamily(Dialer dialer, TlsIdentity.Source identity, ServiceBrowser browser, TvLimits limits, Ports ports) {
        this.dialer = dialer;
        this.identity = identity;
        this.browser = browser;
        this.limits = limits;
        this.ports = ports;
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
        return new CodePairing(connect(address, ports.pairing(), null), own());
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
        SSLSocket socket = connect(address, ports.remote(), certificate);
        TextEntry entry = entries.computeIfAbsent(tv.id(), id -> new TextEntry(limits.textIdleMs, System::currentTimeMillis));
        return new RemoteLink(socket, tv, limits, entry, listener);
    }

    @Override
    public void forget(PairedTv tv) {
        entries.remove(tv.id());
    }

    private SSLSocket connect(InetAddress address, int port, String pin) throws TvError {
        Socket plain = dialer.open(address, port, limits.connectMs);
        return PinnedTls.over(plain, identity, pin, limits.connectMs);
    }

    private X509Certificate own() throws TvError {
        try {
            return identity.get().certificate();
        } catch (GeneralSecurityException e) {
            throw new TvError(TvError.FAILED);
        }
    }
}
