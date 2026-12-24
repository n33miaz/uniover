package br.uniover.app.tv.core;

import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.util.Arrays;
import java.util.regex.Pattern;

/** Wake-on-LAN: six full bytes and the hardware address sixteen times, to the broadcast address of the network. */
final class WakePacket {

    private static final Pattern MAC = Pattern.compile("([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}");

    interface Binder {
        void bind(DatagramSocket socket) throws IOException;
    }

    private WakePacket() {}

    /** {@code null} when {@code mac} is not the address of one device. */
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
        return blank ? null : packet;
    }

    static void send(String mac, InetAddress target, int[] ports, Binder network) {
        byte[] packet = of(mac);
        if (packet == null) {
            return;
        }
        try (DatagramSocket socket = new DatagramSocket()) {
            network.bind(socket);
            socket.setBroadcast(true);
            for (int port : ports) {
                socket.send(new DatagramPacket(packet, packet.length, target, port));
            }
        } catch (IOException e) {
            // The connection attempt that follows tells whether the TV is up.
        }
    }
}
