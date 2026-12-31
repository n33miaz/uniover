package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import java.io.IOException;
import java.net.InetAddress;
import java.net.Socket;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.Base64;

/** An open connection to one channel of the TV. Whether the TV accepts this phone there is the first thing it says. */
record PinnedChannel(Socket plain, WebSocket socket, String certificate) {

    /** The name the TV shows and ties the permission to. Another name would make every TV ask again: it never changes. */
    static final String CLIENT_NAME = "UniOver Phone";
    private static final String PATH = "/api/v2/channels/";

    /** {@code pin} and {@code token} are {@code null} while pairing. Another certificate gets no token. */
    static PinnedChannel open(
        Dialer dialer,
        InetAddress address,
        String channel,
        String pin,
        String token,
        TvLimits limits,
        SamsungOptions options,
        TimeLeft left
    ) throws TvError {
        Socket plain = dialer.open(address, options.remotePort, left.toConnect(limits.connectMs));
        PinnedConnection secure = PinnedConnection.over(plain, pin, left.atMost(limits.exchangeMs));
        try (Deadline whole = new Deadline(plain, left.atMost(limits.exchangeMs))) {
            String name = Base64.getEncoder().encodeToString(CLIENT_NAME.getBytes(StandardCharsets.UTF_8));
            String path =
                PATH + channel + "?name=" + name + (token == null ? "" : "&token=" + URLEncoder.encode(token, "UTF-8"));
            String host = address.getHostAddress() + ":" + options.remotePort;
            WebSocket socket = new WebSocket(secure.socket(), host, path, options.messageMax);
            secure.socket().setSoTimeout(limits.silenceMs / 2);
            return new PinnedChannel(plain, socket, secure.certificate());
        } catch (IOException e) {
            Dialer.closeQuietly(plain);
            throw new TvError(TvError.UNREACHABLE);
        }
    }
}
