package br.uniover.app.tv.core;

import java.io.IOException;
import java.net.ConnectException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.util.Locale;

/** The only way a family reaches a TV: every connection passes the address rule at the moment it is made. */
public final class Dialer {

    private final NetworkAccess network;
    private final AddressRules.Check rule;

    public Dialer(NetworkAccess network, AddressRules.Check rule) {
        this.network = network;
        this.rule = rule;
    }

    /** A connection of a request: with what is left of it at most, and closed when it ends. */
    public Socket open(InetAddress address, int port, int timeoutMs, TimeLeft left) throws TvError {
        return connect(address, port, left.toConnect(timeoutMs), left);
    }

    public Socket open(InetAddress address, int port, int timeoutMs) throws TvError {
        return connect(address, port, timeoutMs, TimeLeft.NO_LIMIT);
    }

    private Socket connect(InetAddress address, int port, int timeoutMs, TimeLeft left) throws TvError {
        if (!rule.allows(address)) {
            throw new TvError(TvError.UNREACHABLE);
        }
        Socket socket = new Socket();
        try {
            left.hold(socket);
            network.bind(socket);
            socket.setTcpNoDelay(true);
            socket.connect(new InetSocketAddress(address, port), timeoutMs);
            return socket;
        } catch (IOException | RuntimeException e) {
            closeQuietly(socket);
            throw new TvError(TvError.UNREACHABLE, isRefusal(e), e instanceof SocketTimeoutException);
        }
    }

    /** Java and Android use one exception for a refusal and for other failures: only the message tells them apart. */
    private static boolean isRefusal(Exception error) {
        String message = error.getMessage();
        return error instanceof ConnectException && message != null && message.toLowerCase(Locale.ROOT).contains("refused");
    }

    public LocalNetwork network() {
        return network.current();
    }

    public static void closeQuietly(AutoCloseable resource) {
        try {
            if (resource != null) {
                resource.close();
            }
        } catch (Exception e) {
            // Already closed: nothing else to release.
        }
    }
}
