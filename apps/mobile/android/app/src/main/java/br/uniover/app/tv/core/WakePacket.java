package br.uniover.app.tv.core;

import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.util.Arrays;
import java.util.List;
import java.util.regex.Pattern;

/** Wake-on-LAN: six full bytes and the hardware address sixteen times, to a broadcast address. */
final class WakePacket {

    private static final Pattern MAC = Pattern.compile("([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}");

    /** 255.255.255.255: some TVs and access points only let this one through. */
    private static final InetAddress LIMITED_BROADCAST = LocalNetwork.toAddress(-1);

    interface Binder {
        void bind(DatagramSocket socket) throws IOException;
    }

    interface Sockets {
        DatagramSocket open() throws IOException;
    }

    private WakePacket() {}

    /** {@code null} when {@code mac} is not the address of one device: a multicast one, or the broadcast one, is of many. */
    static byte[] of(String mac) {
        if (mac == null || !MAC.matcher(mac).matches()) {
            return null;
        }
        byte[] packet = new byte[6 + 16 * 6];
        Arrays.fill(packet, 0, 6, (byte) 0xff);
        boolean blank = true;
        for (int at = 0; at < 6; at++) {
            byte part = (byte) Integer.parseInt(mac.substring(at * 3, at * 3 + 2), 16);
            blank &= part == 0;
            for (int copy = 1; copy <= 16; copy++) {
                packet[copy * 6 + at] = part;
            }
        }
        return blank || (packet[6] & 1) != 0 ? null : packet;
    }

    /** {@code false} when no packet left. */
    static boolean send(String mac, InetAddress target, int[] ports, Binder network) {
        byte[] packet = of(mac);
        return packet != null && send(packet, List.of(target), ports, network, DatagramSocket::new);
    }

    /**
     * To the broadcast address of the network, to the limited one and to {@code last}, the last address of the TV, which a
     * router that holds broadcasts back may still know; {@code null} without it. {@code false} when no packet left.
     */
    static boolean sendWide(
        String mac,
        InetAddress broadcast,
        InetAddress last,
        int[] ports,
        Binder network,
        Sockets sockets
    ) {
        byte[] packet = of(mac);
        List<InetAddress> targets =
            last == null ? List.of(broadcast, LIMITED_BROADCAST) : List.of(broadcast, LIMITED_BROADCAST, last);
        return packet != null && send(packet, targets, ports, network, sockets);
    }

    private static boolean send(byte[] packet, List<InetAddress> targets, int[] ports, Binder network, Sockets sockets) {
        boolean sent = false;
        try (DatagramSocket socket = sockets.open()) {
            network.bind(socket);
            socket.setBroadcast(true);
            for (InetAddress target : targets) {
                for (int port : ports) {
                    try {
                        socket.send(new DatagramPacket(packet, packet.length, target, port));
                        sent = true;
                    } catch (IOException e) {
                        // The other ones may still go.
                    }
                }
            }
        } catch (IOException e) {
            // The connection attempt that follows tells whether the TV is up.
        }
        return sent;
    }
}
