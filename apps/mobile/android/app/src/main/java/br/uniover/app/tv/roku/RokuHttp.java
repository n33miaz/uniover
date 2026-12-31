package br.uniover.app.tv.roku;

import br.uniover.app.tv.core.Deadline;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvError;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * One HTTP request per connection, to one Roku. Every status is an answer, a redirect included: none is followed. The
 * time and the size of the whole answer have a limit.
 */
final class RokuHttp {

    static final int OK = 200;
    static final int FORBIDDEN = 403;
    private static final Pattern STATUS = Pattern.compile("HTTP/1\\.[01] ([1-5][0-9]{2})( .*)?");
    private static final Pattern LENGTH = Pattern.compile("[0-9]{1,9}");
    private static final Pattern CHUNK = Pattern.compile("([0-9a-fA-F]{1,7})[ \\t]*(;.*)?");
    private static final String UNRESERVED = "-_.~";

    /** {@code body} is empty unless the status is {@link #OK}. */
    record Answer(int status, byte[] body) {}

    private final Dialer dialer;
    private final InetAddress address;
    private final RokuOptions options;
    private final TimeLeft left;

    RokuHttp(Dialer dialer, InetAddress address, RokuOptions options) {
        this(dialer, address, options, TimeLeft.NO_LIMIT);
    }

    private RokuHttp(Dialer dialer, InetAddress address, RokuOptions options, TimeLeft left) {
        this.dialer = dialer;
        this.address = address;
        this.options = options;
        this.left = left;
    }

    /** The same Roku, for requests that must also fit in {@code left}. */
    RokuHttp within(TimeLeft left) {
        return new RokuHttp(dialer, address, options, left);
    }

    /** One part of a path, with everything that is not a letter, a digit or {@code -_.~} encoded. */
    static String encode(String part) {
        StringBuilder path = new StringBuilder();
        for (byte value : part.getBytes(StandardCharsets.UTF_8)) {
            char character = (char) (value & 0xff);
            boolean plain =
                (character >= 'a' && character <= 'z') ||
                (character >= 'A' && character <= 'Z') ||
                (character >= '0' && character <= '9') ||
                UNRESERVED.indexOf(character) >= 0;
            path.append(plain ? String.valueOf(character) : String.format(Locale.ROOT, "%%%02X", (int) character));
        }
        return path.toString();
    }

    Answer get(String path) throws TvError {
        return send("GET", path, TvError.UNREACHABLE);
    }

    /**
     * The status of a command. Once it began to leave, no answer means that it may have arrived; {@link TvError#EXPIRED} is of
     * one that did not, because the time ended first.
     */
    int post(String path) throws TvError {
        return send("POST", path, TvError.UNCERTAIN).status();
    }

    private Answer send(String method, String path, String lost) throws TvError {
        long until = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(left.atMost(options.totalMs()));
        Socket socket = dialer.open(address, options.port(), Math.min(options.connectMs(), options.totalMs()), left);
        if (left.ended()) {
            Dialer.closeQuietly(socket);
            throw new TvError(method.equals("GET") ? lost : TvError.EXPIRED);
        }
        long wholeMs = Math.max(0, TimeUnit.NANOSECONDS.toMillis(until - System.nanoTime()));
        try (Deadline whole = new Deadline(socket, wholeMs)) {
            String head =
                method + " " + path + " HTTP/1.1\r\n" +
                "Host: " + address.getHostAddress() + ":" + options.port() + "\r\n" +
                "Accept-Encoding: identity\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            socket.getOutputStream().write(head.getBytes(StandardCharsets.US_ASCII));
            return read(new Source(socket, until, options.maxBytes()), method.equals("GET"));
        } catch (IOException e) {
            throw new TvError(lost);
        } finally {
            Dialer.closeQuietly(socket);
        }
    }

    private static Answer read(Source in, boolean withBody) throws IOException {
        int status = Integer.parseInt(match(STATUS, in.line()).group(1));
        Map<String, String> headers = new HashMap<>();
        for (String line = in.line(); !line.isEmpty(); line = in.line()) {
            int colon = line.indexOf(':');
            if (colon <= 0) {
                throw new IOException("not a header");
            }
            headers.put(line.substring(0, colon).toLowerCase(Locale.ROOT), line.substring(colon + 1).trim());
        }
        if (!withBody || status != OK) {
            return new Answer(status, new byte[0]);
        }
        if (!headers.getOrDefault("content-encoding", "identity").equalsIgnoreCase("identity")) {
            throw new IOException("compressed");
        }
        return new Answer(status, body(in, headers));
    }

    private static byte[] body(Source in, Map<String, String> headers) throws IOException {
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        String coding = headers.get("transfer-encoding");
        String length = headers.get("content-length");
        if (coding != null) {
            if (!coding.equalsIgnoreCase("chunked")) {
                throw new IOException("another coding");
            }
            for (int size = chunk(in); size > 0; size = chunk(in)) {
                in.copy(size, body);
                if (!in.line().isEmpty()) {
                    throw new IOException("a chunk of another size");
                }
            }
        } else if (length != null) {
            in.copy(Integer.parseInt(match(LENGTH, length).group()), body);
        } else {
            for (int next = in.next(); next >= 0; next = in.next()) {
                body.write(next);
            }
        }
        return body.toByteArray();
    }

    private static int chunk(Source in) throws IOException {
        return Integer.parseInt(match(CHUNK, in.line()).group(1), 16);
    }

    private static Matcher match(Pattern pattern, String text) throws IOException {
        Matcher match = pattern.matcher(text);
        if (!match.matches()) {
            throw new IOException("not HTTP");
        }
        return match;
    }

    /** The bytes of one answer. The time left is set before each read, because the timeout of a socket starts again at every byte. */
    private static final class Source {

        private final Socket socket;
        private final InputStream in;
        private final long until;
        private final byte[] buffer = new byte[4096];
        private int left;
        private int at;
        private int size;

        Source(Socket socket, long until, int maxBytes) throws IOException {
            this.socket = socket;
            this.in = socket.getInputStream();
            this.until = until;
            left = maxBytes;
        }

        /** -1 at the end. */
        int next() throws IOException {
            if (at == size) {
                long ms = TimeUnit.NANOSECONDS.toMillis(until - System.nanoTime());
                if (ms <= 0) {
                    throw new SocketTimeoutException();
                }
                socket.setSoTimeout((int) ms);
                at = 0;
                size = Math.max(0, in.read(buffer));
                left -= size;
                if (left < 0) {
                    throw new IOException("too large");
                }
                if (size == 0) {
                    return -1;
                }
            }
            return buffer[at++] & 0xff;
        }

        String line() throws IOException {
            StringBuilder line = new StringBuilder();
            for (int next = some(); next != '\n'; next = some()) {
                line.append((char) next);
            }
            int end = line.length() - 1;
            return end >= 0 && line.charAt(end) == '\r' ? line.substring(0, end) : line.toString();
        }

        void copy(int count, ByteArrayOutputStream to) throws IOException {
            for (int i = 0; i < count; i++) {
                to.write(some());
            }
        }

        private int some() throws IOException {
            int next = next();
            if (next < 0) {
                throw new EOFException();
            }
            return next;
        }
    }
}
