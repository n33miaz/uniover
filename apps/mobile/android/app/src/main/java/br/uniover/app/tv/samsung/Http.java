package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvError;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Map;

/**
 * A small client for what a TV serves in plain HTTP: one request per connection, limited in time and size. It follows no
 * redirect and asks for no compression.
 */
final class Http {

    /** {@code body} is {@code null} when it did not arrive whole or is above the limit. */
    record Response(int status, String body) {
        boolean ok() {
            return status >= 200 && status < 300;
        }
    }

    private final Dialer dialer;
    private final int timeoutMs;
    private final int bodyMax;
    private final TimeLeft left;

    Http(Dialer dialer, int timeoutMs, int bodyMax) {
        this(dialer, timeoutMs, bodyMax, TimeLeft.NO_LIMIT);
    }

    private Http(Dialer dialer, int timeoutMs, int bodyMax, TimeLeft left) {
        this.dialer = dialer;
        this.timeoutMs = timeoutMs;
        this.bodyMax = bodyMax;
        this.left = left;
    }

    /** The same client for requests that must also fit in {@code left}. */
    Http within(TimeLeft left) {
        return new Http(dialer, timeoutMs, bodyMax, left);
    }

    /** The body of a page; {@code null} for any failure. */
    String get(InetAddress address, int port, String path) {
        try {
            Response answer = send(address, port, "GET", path, Map.of(), "");
            return answer.ok() ? answer.body() : null;
        } catch (TvError e) {
            return null;
        }
    }

    /** Fails with {@link TvError#UNREACHABLE} before the first byte and with {@link TvError#UNCERTAIN} after it. */
    Response send(
        InetAddress address,
        int port,
        String method,
        String path,
        Map<String, String> headers,
        String body
    ) throws TvError {
        byte[] content = body.getBytes(StandardCharsets.UTF_8);
        StringBuilder head = new StringBuilder(method + " " + path + " HTTP/1.1\r\n");
        head.append("Host: ").append(address.getHostAddress()).append(':').append(port).append("\r\n");
        head.append("Connection: close\r\nAccept-Encoding: identity\r\n");
        headers.forEach((name, value) -> head.append(name).append(": ").append(value).append("\r\n"));
        head.append("Content-Length: ").append(content.length).append("\r\n\r\n");
        try (
            Socket socket = dialer.open(address, port, left.toConnect(timeoutMs));
            Deadline whole = new Deadline(socket, left.atMost(timeoutMs))
        ) {
            ByteArrayOutputStream request = new ByteArrayOutputStream();
            request.write(head.toString().getBytes(StandardCharsets.US_ASCII));
            request.write(content);
            socket.getOutputStream().write(request.toByteArray());
            InputStream in = new BufferedInputStream(socket.getInputStream());
            HttpHead answer = HttpHead.read(in);
            return new Response(answer.status(), body(in, answer));
        } catch (IOException e) {
            throw new TvError(TvError.UNCERTAIN);
        }
    }

    private String body(InputStream in, HttpHead head) {
        String encoding = head.header("content-encoding");
        if (!encoding.isEmpty() && !"identity".equalsIgnoreCase(encoding)) {
            return null;
        }
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try {
            if ("chunked".equalsIgnoreCase(head.header("transfer-encoding"))) {
                for (int size = chunk(in); size > 0; size = chunk(in)) {
                    copy(in, bytes, size);
                    line(in);
                }
            } else if (!head.header("content-length").isEmpty()) {
                copy(in, bytes, Integer.parseInt(head.header("content-length")));
            } else {
                for (int next = in.read(); next >= 0; next = in.read()) {
                    if (bytes.size() >= bodyMax) {
                        return null;
                    }
                    bytes.write(next);
                }
            }
        } catch (IOException | NumberFormatException e) {
            return null;
        }
        return new String(bytes.toByteArray(), StandardCharsets.UTF_8);
    }

    private static int chunk(InputStream in) throws IOException {
        return Integer.parseInt(line(in).split(";", 2)[0].trim(), 16);
    }

    private static String line(InputStream in) throws IOException {
        StringBuilder text = new StringBuilder();
        for (int next = in.read(); next != '\n'; next = in.read()) {
            if (next < 0 || text.length() > 256) {
                throw new IOException("cut");
            }
            text.append((char) next);
        }
        return text.toString().trim();
    }

    private void copy(InputStream in, ByteArrayOutputStream out, int size) throws IOException {
        if (size < 0 || size > bodyMax - out.size()) {
            throw new IOException("size");
        }
        byte[] part = new byte[4096];
        for (int left = size; left > 0; ) {
            int count = in.read(part, 0, Math.min(left, part.length));
            if (count < 0) {
                throw new IOException("cut");
            }
            out.write(part, 0, count);
            left -= count;
        }
    }
}
