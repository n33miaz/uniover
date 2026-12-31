package br.uniover.app.tv.adb;

import br.uniover.app.tv.core.Deadline;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvQuestion;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.concurrent.TimeUnit;

/**
 * One connection to the debugging port of a TV (AOSP, {@code protocol.txt}): the greeting, then one command at a time. The
 * TV shows its notice only when a public key is offered, which needs a {@link TvQuestion}.
 */
final class AdbWire implements AutoCloseable {

    private static final int CNXN = 0x4e584e43;
    private static final int AUTH = 0x48545541;
    private static final int OPEN = 0x4e45504f;
    private static final int OKAY = 0x59414b4f;
    private static final int CLSE = 0x45534c43;
    private static final int WRTE = 0x45545257;
    private static final int AUTH_TOKEN = 1;
    private static final int AUTH_SIGNATURE = 2;
    private static final int AUTH_PUBLIC_KEY = 3;
    private static final int TOKEN_BYTES = 20;
    private static final int VERSION = 0x01000000;
    private static final int HEADER_BYTES = 24;
    private static final int PAYLOAD_MAX = 16 * 1024;
    /** The longest piece of a file (AOSP, {@code SYNC.TXT}). */
    private static final int PIECE_MAX = 64 * 1024;
    /** A regular file that everyone reads and only its owner changes. */
    private static final int FILE_MODE = 0100644;
    private static final int ANSWER_BYTES = 8;
    private static final byte[] NOTHING = new byte[0];

    private record Packet(int command, int arg0, int arg1, byte[] data) {}

    private final Socket socket;
    private final TvLimits limits;
    /** Every command also ends with this, whatever its own limit. */
    private final TimeLeft left;
    private int lastStream;
    /** The longest packet both sides accept. */
    private int packetMax = PAYLOAD_MAX;

    /** What still runs on a healthy connection when its user closes it. */
    private Runnable last;

    private AdbWire(Socket socket, TvLimits limits, TimeLeft left) {
        this.socket = socket;
        this.limits = limits;
        this.left = left;
    }

    /** {@code question}: {@code null} to enter only with a key the TV already knows. */
    static AdbWire connect(Socket socket, AdbKey key, TvQuestion question, TvLimits limits) throws TvError {
        return connect(socket, key, question, limits, TimeLeft.NO_LIMIT);
    }

    static AdbWire connect(Socket socket, AdbKey key, TvQuestion question, TvLimits limits, TimeLeft left) throws TvError {
        AdbWire wire = new AdbWire(socket, limits, left);
        try {
            if (wire.enters(key) || (question != null && wire.isAllowed(key, question))) {
                return wire;
            }
        } catch (TvError e) {
            wire.close();
            throw e;
        } catch (GeneralSecurityException | RuntimeException e) {
            wire.close();
            throw new TvError(TvError.FAILED);
        }
        wire.close();
        throw new TvError(TvError.ADB_UNAUTHORIZED);
    }

    private boolean enters(AdbKey key) throws TvError, GeneralSecurityException {
        try (Deadline whole = new Deadline(socket, left.atMost(limits.adbCommandMs))) {
            write(CNXN, VERSION, PAYLOAD_MAX, text("host::"));
            Packet answer = greeting();
            if (answer.command() == CNXN) {
                return true;
            }
            write(AUTH, AUTH_SIGNATURE, 0, key.sign(answer.data()));
            return greeting().command() == CNXN;
        } catch (IOException e) {
            throw new TvError(TvError.ADB_UNREACHABLE);
        }
    }

    private boolean isAllowed(AdbKey key, TvQuestion question) throws TvError {
        Deadline whole = new Deadline(socket, limits.adbAllowMs);
        try (whole) {
            write(AUTH, AUTH_PUBLIC_KEY, 0, key.offer());
            question.show();
            return greeting().command() == CNXN;
        } catch (IOException e) {
            question.refuseCancelled();
            if (whole.passed()) {
                return false;
            }
            throw new TvError(TvError.ADB_UNREACHABLE);
        }
    }

    /** The TV is in ({@code CNXN}) or wants a proof of who the phone is ({@code AUTH}). */
    private Packet greeting() throws IOException {
        Packet packet = read();
        boolean token = packet.command() == AUTH && packet.arg0() == AUTH_TOKEN && packet.data().length == TOKEN_BYTES;
        if (packet.command() != CNXN && !token) {
            throw new IOException("not a greeting");
        }
        if (packet.command() == CNXN && packet.arg1() > 0) {
            packetMax = Math.min(PAYLOAD_MAX, packet.arg1());
        }
        return packet;
    }

    /** Runs a command of this package and gives what it wrote. After a failure the connection is of no more use. */
    String shell(String command) throws TvError {
        return shell(command, limits.adbCommandMs);
    }

    String shell(String command, long ms) throws TvError {
        if (left.ended()) {
            drop();
            throw new TvError(TvError.ADB_UNREACHABLE);
        }
        int stream = ++lastStream;
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        try (Deadline whole = new Deadline(socket, left.atMost(ms))) {
            write(OPEN, stream, 0, text("shell:" + command));
            while (true) {
                Packet packet = read();
                if (packet.arg1() != stream) {
                    continue;
                }
                if (packet.command() == CLSE) {
                    if (packet.arg0() == 0) {
                        throw new IOException("not opened");
                    }
                    write(CLSE, stream, packet.arg0(), NOTHING);
                    return new String(output.toByteArray(), StandardCharsets.UTF_8);
                }
                if (packet.command() == WRTE) {
                    if (output.size() + packet.data().length > limits.adbOutputMax) {
                        throw new IOException("too long");
                    }
                    output.write(packet.data());
                    write(OKAY, stream, packet.arg0(), NOTHING);
                }
            }
        } catch (IOException e) {
            drop();
            throw new TvError(TvError.ADB_UNREACHABLE);
        }
    }

    /**
     * Writes a file by the sync service (AOSP, {@code SYNC.TXT}). {@code false} when the TV refused it: the connection still
     * serves. After a failure it does not.
     */
    boolean push(byte[] content, String path, long ms) throws TvError {
        int stream = ++lastStream;
        ByteArrayOutputStream answer = new ByteArrayOutputStream();
        try (Deadline whole = new Deadline(socket, ms)) {
            write(OPEN, stream, 0, text("sync:"));
            int remote = accepted(stream, answer);
            byte[] target = (path + "," + FILE_MODE).getBytes(StandardCharsets.UTF_8);
            send(stream, remote, sync("SEND", target.length, target, 0, target.length), answer);
            // A TV that refuses says it at once: the rest of the file has no use.
            for (int at = 0; at < content.length && answer.size() == 0; at += PIECE_MAX) {
                int length = Math.min(PIECE_MAX, content.length - at);
                send(stream, remote, sync("DATA", length, content, at, length), answer);
            }
            if (answer.size() == 0) {
                send(stream, remote, sync("DONE", (int) TimeUnit.MILLISECONDS.toSeconds(System.currentTimeMillis()), NOTHING, 0, 0), answer);
            }
            while (answer.size() < ANSWER_BYTES) {
                Packet packet = read();
                if (packet.arg1() == stream) {
                    take(packet, stream, answer);
                }
            }
            write(CLSE, stream, remote, NOTHING);
            return new String(answer.toByteArray(), 0, 4, StandardCharsets.US_ASCII).equals("OKAY");
        } catch (IOException e) {
            drop();
            throw new TvError(TvError.ADB_UNREACHABLE);
        }
    }

    private static byte[] sync(String kind, int number, byte[] data, int from, int length) {
        return ByteBuffer.allocate(ANSWER_BYTES + length)
            .order(ByteOrder.LITTLE_ENDIAN)
            .put(kind.getBytes(StandardCharsets.US_ASCII))
            .putInt(number)
            .put(data, from, length)
            .array();
    }

    private void send(int stream, int remote, byte[] message, ByteArrayOutputStream answer) throws IOException {
        for (int at = 0; at < message.length; at += packetMax) {
            write(WRTE, stream, remote, Arrays.copyOfRange(message, at, Math.min(message.length, at + packetMax)));
            accepted(stream, answer);
        }
    }

    /** Waits for the TV to take the last packet, and gives its number of the stream. */
    private int accepted(int stream, ByteArrayOutputStream answer) throws IOException {
        while (true) {
            Packet packet = read();
            if (packet.arg1() == stream && packet.command() == OKAY) {
                return packet.arg0();
            }
            if (packet.arg1() == stream) {
                take(packet, stream, answer);
            }
        }
    }

    private void take(Packet packet, int stream, ByteArrayOutputStream answer) throws IOException {
        if (packet.command() == CLSE || answer.size() + packet.data().length > limits.adbOutputMax) {
            throw new IOException("not an answer");
        }
        if (packet.command() == WRTE) {
            answer.write(packet.data());
            write(OKAY, stream, packet.arg0(), NOTHING);
        }
    }

    private static byte[] text(String text) {
        return (text + "\0").getBytes(StandardCharsets.UTF_8);
    }

    private void write(int command, int arg0, int arg1, byte[] data) throws IOException {
        int sum = 0;
        for (byte part : data) {
            sum += part & 0xff;
        }
        ByteBuffer packet = ByteBuffer.allocate(HEADER_BYTES + data.length).order(ByteOrder.LITTLE_ENDIAN);
        packet.putInt(command).putInt(arg0).putInt(arg1).putInt(data.length).putInt(sum).putInt(~command).put(data);
        socket.getOutputStream().write(packet.array());
    }

    private Packet read() throws IOException {
        DataInputStream in = new DataInputStream(socket.getInputStream());
        byte[] header = new byte[HEADER_BYTES];
        in.readFully(header);
        ByteBuffer fields = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN);
        int command = fields.getInt();
        int arg0 = fields.getInt();
        int arg1 = fields.getInt();
        int length = fields.getInt();
        fields.getInt();
        if (fields.getInt() != ~command || length < 0 || length > PAYLOAD_MAX) {
            throw new IOException("not a packet");
        }
        byte[] data = new byte[length];
        in.readFully(data);
        return new Packet(command, arg0, arg1, data);
    }

    /** Not run when the time of this connection ended first, or its thread was told to stop. */
    void beforeClose(Runnable work) {
        last = work;
    }

    /** After a failure nothing more runs here. */
    private void drop() {
        last = null;
        Dialer.closeQuietly(socket);
    }

    @Override
    public void close() {
        Runnable work = last;
        last = null;
        if (work != null && !left.ended() && !Thread.currentThread().isInterrupted()) {
            work.run();
        }
        Dialer.closeQuietly(socket);
    }
}
