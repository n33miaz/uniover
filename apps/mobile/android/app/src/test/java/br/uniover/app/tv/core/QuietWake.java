package br.uniover.app.tv.core;

import java.net.DatagramPacket;
import java.net.DatagramSocket;

/** For the tests of a family that turn a TV with a hardware address on. */
public final class QuietWake {

    private QuietWake() {}

    /** The wake packets of {@code sessions} count as sent, and none leaves this computer. */
    public static void on(TvSessions sessions) {
        sessions.wakeSockets = () ->
            new DatagramSocket() {
                @Override
                public void send(DatagramPacket packet) {}
            };
    }
}
