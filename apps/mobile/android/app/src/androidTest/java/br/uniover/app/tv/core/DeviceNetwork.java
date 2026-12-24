package br.uniover.app.tv.core;

import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;

/** The network of these tests: only the fake TVs on loopback, whatever network the device is on. */
public final class DeviceNetwork implements NetworkAccess {

    public static Dialer dialer() {
        return new Dialer(new DeviceNetwork(), InetAddress::isLoopbackAddress);
    }

    @Override
    public LocalNetwork current() {
        return null;
    }

    @Override
    public void bind(Socket socket) {}

    @Override
    public void bind(DatagramSocket socket) {}
}
