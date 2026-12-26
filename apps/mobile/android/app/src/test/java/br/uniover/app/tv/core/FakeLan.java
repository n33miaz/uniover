package br.uniover.app.tv.core;

import java.io.DataInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.Proxy;
import java.net.ProxySelector;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketAddress;
import java.net.URI;
import java.util.List;
import java.util.Queue;
import java.util.Set;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.LinkedBlockingQueue;

/**
 * A local network that exists only on the loopback interface. While it is open, every socket that connects to another
 * address goes to a SOCKS server here, which plays the device at that address: no test reaches a real network.
 */
final class FakeLan extends ProxySelector implements AutoCloseable {

    enum Answer {
        ACCEPT,
        REFUSE,
        /** The device never answers: the connection ends by the timeout of the caller. */
        SILENCE,
    }

    interface Devices {
        Answer at(String address) throws Exception;
    }

    /** Every connection asked, as {@code address:port}. */
    final Queue<String> asked = new ConcurrentLinkedQueue<>();
    /** The devices whose accepted connection the caller closed. */
    final BlockingQueue<String> closed = new LinkedBlockingQueue<>();

    private final Devices devices;
    private final ProxySelector before = ProxySelector.getDefault();
    /** The connections that nobody closed yet. */
    final Set<Socket> open = ConcurrentHashMap.newKeySet();
    private final ServerSocket server;

    FakeLan(Devices devices) throws IOException {
        this.devices = devices;
        server = new ServerSocket(0, 64, InetAddress.getLoopbackAddress());
        start(this::acceptAll);
        ProxySelector.setDefault(this);
    }

    @Override
    public List<Proxy> select(URI uri) {
        boolean loopback = uri.getHost() == null || uri.getHost().equals("localhost") || uri.getHost().startsWith("127.");
        return List.of(loopback ? Proxy.NO_PROXY : new Proxy(Proxy.Type.SOCKS, server.getLocalSocketAddress()));
    }

    @Override
    public void connectFailed(URI uri, SocketAddress address, IOException e) {
        // The caller sees the same failure.
    }

    @Override
    public void close() throws IOException {
        ProxySelector.setDefault(before);
        server.close();
        for (Socket socket : open) {
            socket.close();
        }
    }

    private static void start(Runnable work) {
        Thread thread = new Thread(work, "fake-lan");
        thread.setDaemon(true);
        thread.start();
    }

    private void acceptAll() {
        while (true) {
            try {
                Socket socket = server.accept();
                open.add(socket);
                start(() -> serve(socket));
            } catch (IOException e) {
                return;
            }
        }
    }

    /** One SOCKS 5 connection without authentication (RFC 1928). */
    private void serve(Socket socket) {
        try (socket) {
            DataInputStream in = new DataInputStream(socket.getInputStream());
            OutputStream out = socket.getOutputStream();
            in.readUnsignedByte();
            in.readFully(new byte[in.readUnsignedByte()]);
            out.write(new byte[] { 5, 0 });
            in.readFully(new byte[4]);
            byte[] target = new byte[4];
            in.readFully(target);
            String address = InetAddress.getByAddress(target).getHostAddress();
            asked.add(address + ":" + in.readUnsignedShort());
            Answer answer = devices.at(address);
            if (answer != Answer.SILENCE) {
                out.write(new byte[] { 5, (byte) (answer == Answer.ACCEPT ? 0 : 5), 0, 1, 0, 0, 0, 0, 0, 0 });
            }
            if (answer != Answer.REFUSE && in.read() < 0 && answer == Answer.ACCEPT) {
                closed.add(address);
            }
        } catch (Exception e) {
            // The connection ended: the caller sees it closed.
        } finally {
            open.remove(socket);
        }
    }
}
