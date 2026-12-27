package br.uniover.app.tv.core;

import android.content.Context;
import android.os.SystemClock;
import com.getcapacitor.Bridge;
import java.net.InetAddress;
import java.util.function.LongSupplier;
import java.util.function.Predicate;

/**
 * Sends the wake packet to the broadcast address of the current network. In the package of {@link WakePacket}, so that the
 * packet and the network of the phone have one implementation, for the TV and for the PC.
 */
public final class LocalWake {

    public static final String PERMISSION = UniOverTv.LOCAL_NETWORK_PERMISSION;
    /** The rest between two bursts, whatever the PC. */
    public static final long GAP_MS = 5_000;
    static final int[] PORTS = { 9, 7 };
    /** RFC 1918, for IPv4. */
    static final Predicate<InetAddress> PRIVATE = InetAddress::isSiteLocalAddress;

    private final NetworkAccess network;
    private final Predicate<InetAddress> rule;
    private final int[] ports;
    private final SlidingLimit bursts;

    public LocalWake(Context context) {
        this(TvStack.of(context).network, PRIVATE, PORTS, GAP_MS, SystemClock::elapsedRealtime);
    }

    /** {@code rule} decides on which networks, by the address of the phone there, the app may send. */
    public LocalWake(NetworkAccess network, Predicate<InetAddress> rule, int[] ports, long gapMs, LongSupplier clock) {
        this.network = network;
        this.rule = rule;
        this.ports = ports;
        this.bursts = new SlidingLimit(1, gapMs, clock);
    }

    /** The hardware address of one device: never a multicast address nor the broadcast one. */
    public static boolean isDevice(String mac) {
        byte[] packet = WakePacket.of(mac);
        return packet != null && (packet[6] & 1) == 0;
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
        InetAddress target = target();
        if (target == null) {
            throw new TvError(TvError.NO_NETWORK);
        }
        if (!bursts.tryUse()) {
            throw new TvError(TvError.RATE_LIMITED);
        }
        WakePacket.send(mac, target, ports, network::bind);
    }

    InetAddress target() {
        LocalNetwork now = network.current();
        return now != null && rule.test(now.address()) ? now.broadcast() : null;
    }
}
