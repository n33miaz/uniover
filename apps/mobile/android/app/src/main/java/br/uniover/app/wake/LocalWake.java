package br.uniover.app.tv.core;

import android.content.Context;
import android.os.SystemClock;
import com.getcapacitor.Bridge;
import java.net.InetAddress;
import java.util.function.Function;
import java.util.function.LongSupplier;

/**
 * Sends the wake packet to the broadcast address of the current network. In the package of {@link WakePacket}, so that the
 * packet and the network of the phone have one implementation, for the TV and for the PC.
 */
public final class LocalWake {

    public static final String PERMISSION = UniOverTv.LOCAL_NETWORK_PERMISSION;
    /** The rest between two bursts, whatever the PC. */
    public static final long GAP_MS = 5_000;
    static final int[] PORTS = { 9, 7 };

    private final NetworkAccess network;
    private final Function<LocalNetwork, InetAddress> broadcast;
    private final int[] ports;
    private final SlidingLimit bursts;

    public LocalWake(Context context) {
        this(TvStack.of(context).network, AddressRules::broadcast, PORTS, GAP_MS, SystemClock::elapsedRealtime);
    }

    /** {@code broadcast}: where the packet goes on a network, or {@code null} on one where the app may not send. */
    public LocalWake(
        NetworkAccess network,
        Function<LocalNetwork, InetAddress> broadcast,
        int[] ports,
        long gapMs,
        LongSupplier clock
    ) {
        this.network = network;
        this.broadcast = broadcast;
        this.ports = ports;
        this.bursts = new SlidingLimit(1, gapMs, clock);
    }

    /** The hardware address of one device: never a multicast address nor the broadcast one. */
    public static boolean isDevice(String mac) {
        return WakePacket.of(mac) != null;
    }

    /** The same origin rule as the other plugins of the app. */
    public static boolean isOriginBound(Bridge bridge) {
        return TvPluginCalls.isOriginBound(bridge);
    }

    public boolean hasNetwork() {
        return target() != null;
    }

    /** The end of this call means that the packets left, not that the PC woke up. */
    public void wake(String mac) throws TvError {
        if (!isDevice(mac)) {
            throw new TvError(TvError.INVALID);
        }
        NetworkAccess home = network.snapshot();
        InetAddress target = target(home);
        if (target == null) {
            throw new TvError(TvError.NO_NETWORK);
        }
        if (!bursts.tryUse()) {
            throw new TvError(TvError.RATE_LIMITED);
        }
        if (!WakePacket.send(mac, target, ports, home::bind)) {
            throw new TvError(TvError.NO_NETWORK);
        }
    }

    InetAddress target() {
        return target(network.snapshot());
    }

    private InetAddress target(NetworkAccess home) {
        return home == null ? null : broadcast.apply(home.current());
    }
}
