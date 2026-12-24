package br.uniover.app.tv.core;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.util.ArrayList;
import java.util.List;

/** Which addresses the app may talk to: another device of the private IPv4 network the phone is on now, never its gateway. */
public final class AddressRules {

    /** Decides at the moment of each use, because the network changes under the app. */
    public interface Check {
        boolean allows(InetAddress address);
    }

    /** The largest search: the /24 around the phone, even on a wider network. */
    static final int SEARCH_PREFIX = 24;

    private AddressRules() {}

    public static boolean allows(InetAddress address, LocalNetwork network) {
        if (network == null || !(address instanceof Inet4Address) || !(network.address() instanceof Inet4Address)) {
            return false;
        }
        int candidate = LocalNetwork.toInt(address);
        int own = LocalNetwork.toInt(network.address());
        int mask = network.mask();
        return (
            isPrivate(candidate) &&
            isPrivate(own) &&
            (candidate & mask) == (own & mask) &&
            candidate != own &&
            candidate != (own & mask) &&
            candidate != ((own & mask) | ~mask) &&
            !network.gateways().contains(address)
        );
    }

    static List<InetAddress> searchable(LocalNetwork network) {
        List<InetAddress> hosts = new ArrayList<>();
        if (network == null || !(network.address() instanceof Inet4Address)) {
            return hosts;
        }
        int mask = network.mask() | (-1 << (32 - SEARCH_PREFIX));
        int first = LocalNetwork.toInt(network.address()) & mask;
        for (int host = first; host <= (first | ~mask); host++) {
            InetAddress address = LocalNetwork.toAddress(host);
            if (allows(address, network)) {
                hosts.add(address);
            }
        }
        return hosts;
    }

    /** RFC 1918. */
    private static boolean isPrivate(int address) {
        return (
            (address & 0xff000000) == 0x0a000000 ||
            (address & 0xfff00000) == 0xac100000 ||
            (address & 0xffff0000) == 0xc0a80000
        );
    }
}
