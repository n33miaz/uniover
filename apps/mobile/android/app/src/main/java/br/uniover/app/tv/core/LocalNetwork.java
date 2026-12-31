package br.uniover.app.tv.core;

import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.List;

/** The Wi-Fi or cable network the phone is on now: its own IPv4 address, the prefix and the gateways. */
public record LocalNetwork(InetAddress address, int prefix, List<InetAddress> gateways) {

    int mask() {
        return prefix <= 0 ? 0 : -1 << (32 - Math.min(prefix, 32));
    }

    /** Only the sum. Whether anything may be sent there is for {@link AddressRules#broadcast}. */
    InetAddress broadcast() {
        return toAddress((toInt(address) & mask()) | ~mask());
    }

    static int toInt(InetAddress address) {
        int value = 0;
        for (byte part : address.getAddress()) {
            value = (value << 8) | (part & 0xff);
        }
        return value;
    }

    static InetAddress toAddress(int value) {
        try {
            return InetAddress.getByAddress(
                new byte[] { (byte) (value >>> 24), (byte) (value >>> 16), (byte) (value >>> 8), (byte) value }
            );
        } catch (UnknownHostException e) {
            throw new IllegalStateException(e);
        }
    }

    @Override
    public String toString() {
        return "LocalNetwork";
    }
}
