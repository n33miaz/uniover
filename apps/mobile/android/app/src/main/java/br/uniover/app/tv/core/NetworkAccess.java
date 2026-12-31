package br.uniover.app.tv.core;

import java.io.IOException;
import java.net.DatagramSocket;
import java.net.Socket;

/** The local network of the phone. {@link #bind} keeps a socket on it, whatever the default route is. */
public interface NetworkAccess {
    /** {@code null} away from Wi-Fi and cable, and under a VPN. */
    LocalNetwork current();

    /**
     * The network of now, held: its {@link #current} never changes, and its {@link #bind} reaches that same network or fails.
     * What goes to a whole network takes the address and the socket from one of these. {@code null} when there is none.
     */
    default NetworkAccess snapshot() {
        return null;
    }

    void bind(Socket socket) throws IOException;

    void bind(DatagramSocket socket) throws IOException;
}
