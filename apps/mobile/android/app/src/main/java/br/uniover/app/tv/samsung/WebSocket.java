package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.Deadline;
import br.uniover.app.tv.core.TimeLeft;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;

/**
 * The client side of a WebSocket (RFC 6455) over a connection already open: text messages, pings and the closing. One
 * thread reads; any thread writes.
 */
final class WebSocket {

    private static final String GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    private static final int CONTINUATION = 0;
    private static final int TEXT = 1;
    private static final int CLOSE = 8;
    private static final int PING = 9;
    private static final int PONG = 10;
    private static final int LAST = 0x80;
    private static final int MASKED = 0x80;
    private static final int CONTROL_MAX = 125;
    private static final int NORMAL = 1000;
    private static final int PROTOCOL_ERROR = 1002;
    private static final int TOO_LARGE = 1009;
    private static final SecureRandom RANDOM = new SecureRandom();

    private final Socket socket;
    /** Under {@link #socket}: closing it ends a write that the other side does not take, which TLS would wait for. */
    private final Socket plain;
    private final DataInputStream in;
    private final int messageMax;
    private final ReentrantLock writing = new ReentrantLock();
    /** The parts of a message still arriving; {@code null} between two messages. */
    private ByteArrayOutputStream parts;
    /** The other side answered a ping of this connection once, so its silence means something. */
    private boolean answersPings;
    private boolean waitsPong;

    /** Asks for the channel and returns when the other side opened it. */
    WebSocket(Socket socket, Socket plain, String host, String path, int messageMax) throws IOException {
        this.socket = socket;
        this.plain = plain;
        this.messageMax = messageMax;
        in = new DataInputStream(new BufferedInputStream(socket.getInputStream()));
        String key = Base64.getEncoder().encodeToString(random(16));
        String request =
            "GET " +
            path +
            " HTTP/1.1\r\nHost: " +
            host +
            "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
            "Sec-WebSocket-Key: " +
            key +
            "\r\nSec-WebSocket-Version: 13\r\n\r\n";
        socket.getOutputStream().write(request.getBytes(StandardCharsets.US_ASCII));
        socket.getOutputStream().flush();
        HttpHead head = HttpHead.read(in);
        if (
            head.status() != 101 ||
            !"websocket".equalsIgnoreCase(head.header("upgrade")) ||
            !proof(key).equals(head.header("sec-websocket-accept"))
        ) {
            throw new IOException("not a websocket");
        }
    }

    private static String proof(String key) throws IOException {
        try {
            byte[] text = (key + GUID).getBytes(StandardCharsets.US_ASCII);
            return Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1").digest(text));
        } catch (GeneralSecurityException e) {
            throw new IOException("no digest");
        }
    }

    private static byte[] random(int size) {
        byte[] bytes = new byte[size];
        RANDOM.nextBytes(bytes);
        return bytes;
    }

    /**
     * The next text message. {@link SocketTimeoutException} only between two frames, and then it may be called again; any
     * other failure is the end of the connection.
     */
    String next() throws IOException {
        while (true) {
            int first = in.read();
            if (first < 0) {
                throw new IOException("ended");
            }
            waitsPong = false;
            byte[] payload;
            try {
                payload = payload(first);
            } catch (SocketTimeoutException e) {
                throw new IOException("cut");
            }
            switch (first & 0x0f) {
                case PING -> send(PONG, payload);
                case PONG -> answersPings = true;
                case CLOSE -> throw new IOException("closed");
                default -> {
                    parts.write(payload);
                    if ((first & LAST) != 0) {
                        String text = new String(parts.toByteArray(), StandardCharsets.UTF_8);
                        parts = null;
                        return text;
                    }
                }
            }
        }
    }

    /** Checks the frame before taking its content: the size is known first. */
    private byte[] payload(int first) throws IOException {
        int second = in.readUnsignedByte();
        long length = second & 0x7f;
        if (length == 126) {
            length = in.readUnsignedShort();
        } else if (length == 127) {
            length = in.readLong();
        }
        int kind = first & 0x0f;
        boolean valid = switch (kind) {
            case TEXT -> parts == null;
            case CONTINUATION -> parts != null;
            case CLOSE, PING, PONG -> (first & LAST) != 0 && length <= CONTROL_MAX;
            default -> false;
        };
        // The three bits after the first one belong to extensions, and none was asked for. A server masks nothing.
        if (!valid || (first & 0x70) != 0 || (second & MASKED) != 0) {
            throw refuse(PROTOCOL_ERROR);
        }
        if (kind == TEXT) {
            parts = new ByteArrayOutputStream();
        }
        if (length < 0 || (kind <= TEXT && length > messageMax - parts.size())) {
            throw refuse(TOO_LARGE);
        }
        byte[] payload = new byte[(int) length];
        in.readFully(payload);
        return payload;
    }

    private IOException refuse(int why) {
        sayGoodbye(why);
        return new IOException("refused");
    }

    void send(String text) throws IOException {
        send(TEXT, text.getBytes(StandardCharsets.UTF_8));
    }

    /** {@code false} when {@code left} ended before the first byte. A write still on its way at that end fails. */
    boolean send(String text, TimeLeft left) throws IOException {
        return send(TEXT, text.getBytes(StandardCharsets.UTF_8), left);
    }

    /** After a silence: {@code false} when a side that answers pings left the last one without an answer. */
    boolean stillThere() throws IOException {
        if (waitsPong && answersPings) {
            return false;
        }
        waitsPong = true;
        send(PING, new byte[0]);
        return true;
    }

    private void send(int kind, byte[] payload) throws IOException {
        send(kind, payload, TimeLeft.NO_LIMIT);
    }

    private boolean send(int kind, byte[] payload, TimeLeft left) throws IOException {
        ByteArrayOutputStream frame = new ByteArrayOutputStream();
        frame.write(LAST | kind);
        if (payload.length <= CONTROL_MAX) {
            frame.write(MASKED | payload.length);
        } else if (payload.length <= 0xffff) {
            frame.write(MASKED | 126);
            frame.write(payload.length >> 8);
            frame.write(payload.length);
        } else {
            throw new IOException("too long");
        }
        byte[] mask = random(4);
        frame.write(mask);
        for (int i = 0; i < payload.length; i++) {
            frame.write(payload[i] ^ mask[i % 4]);
        }
        if (!turnWithin(left)) {
            return false;
        }
        try {
            if (left.ended()) {
                return false;
            }
            try (Deadline whole = left == TimeLeft.NO_LIMIT ? null : new Deadline(plain, left.ms())) {
                socket.getOutputStream().write(frame.toByteArray());
                socket.getOutputStream().flush();
            }
            return true;
        } finally {
            writing.unlock();
        }
    }

    private boolean turnWithin(TimeLeft left) {
        if (left == TimeLeft.NO_LIMIT) {
            writing.lock();
            return true;
        }
        try {
            return writing.tryLock(left.ms(), TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        }
    }

    /** Tells the other side, when that does not wait for a write in course. The connection is closed by its owner. */
    void sayGoodbye() {
        sayGoodbye(NORMAL);
    }

    private void sayGoodbye(int why) {
        if (!writing.tryLock()) {
            return;
        }
        try {
            send(CLOSE, new byte[] { (byte) (why >> 8), (byte) why });
        } catch (IOException | RuntimeException e) {
            // The connection is over anyway. Android also refuses here a write on the main thread.
        } finally {
            writing.unlock();
        }
    }
}
