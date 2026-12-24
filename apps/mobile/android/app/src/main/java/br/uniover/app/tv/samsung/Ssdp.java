package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.NetworkAccess;
import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/** Asks one TV where its descriptions are: to it alone first and, without an answer, to the group. */
final class Ssdp {

    private static final String[] TARGETS = { "upnp:rootdevice", "urn:schemas-upnp-org:device:MediaRenderer:1" };

    private Ssdp() {}

    /** The answers come straight to the socket that asked, so this needs no multicast lock. */
    static List<String> locations(InetAddress tv, NetworkAccess network, SamsungOptions options) {
        List<String> found = new ArrayList<>();
        try (DatagramSocket socket = new DatagramSocket()) {
            network.bind(socket);
            for (InetAddress target : new InetAddress[] { tv, InetAddress.getByName(options.ssdpGroup) }) {
                for (String kind : TARGETS) {
                    byte[] question = (
                        "M-SEARCH * HTTP/1.1\r\nHOST:239.255.255.250:1900\r\nMAN:\"ssdp:discover\"\r\nMX:1\r\nST:" +
                        kind +
                        "\r\n\r\n"
                    ).getBytes(StandardCharsets.US_ASCII);
                    socket.send(new DatagramPacket(question, question.length, target, options.ssdpPort));
                }
                collect(socket, tv, options, found);
                if (!found.isEmpty()) {
                    break;
                }
            }
        } catch (IOException e) {
            // No answer: the volume stays unknown.
        }
        return found;
    }

    private static void collect(
        DatagramSocket socket,
        InetAddress tv,
        SamsungOptions options,
        List<String> found
    ) throws IOException {
        long until = System.nanoTime() + options.ssdpListenMs * 1_000_000;
        for (long left = options.ssdpListenMs; left > 0; left = (until - System.nanoTime()) / 1_000_000) {
            DatagramPacket answer = new DatagramPacket(new byte[8192], 8192);
            socket.setSoTimeout((int) left);
            try {
                socket.receive(answer);
            } catch (SocketTimeoutException e) {
                return;
            }
            if (!tv.equals(answer.getAddress())) {
                continue;
            }
            String location = location(
                new String(answer.getData(), 0, answer.getLength(), StandardCharsets.ISO_8859_1)
            );
            if (!location.isEmpty() && !found.contains(location) && found.size() < options.ssdpAnswers) {
                found.add(location);
            }
        }
    }

    private static String location(String answer) {
        try {
            return HttpHead.parse(answer).header("location");
        } catch (IOException e) {
            return "";
        }
    }
}
