package br.uniover.app.tv.adb;

import br.uniover.app.tv.core.Deadline;
import br.uniover.app.tv.core.Dialer;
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
    private static final byte[] NOTHING = new byte[0];

    private record Packet(int command, int arg0, int arg1, byte[] data) {}

    private final Socket socket;
    private final TvLimits limits;
    private int lastStream;

    private AdbWire(Socket socket, TvLimits limits) {
        this.socket = socket;
        this.limits = limits;
    }

    /** {@code question}: {@code null} to enter only with a key the TV already knows. */
    static AdbWire connect(Socket socket, AdbKey key, TvQuestion question, TvLimits limits) throws TvError {
        AdbWire wire = new AdbWire(socket, limits);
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
        try (Deadline whole = new Deadline(socket, limits.adbCommandMs)) {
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
        return packet;
    }

    /** Runs a command of this package and gives what it wrote. After a failure the connection is of no more use. */
    String shell(String command) throws TvError {
        int stream = ++lastStream;
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        try (Deadline whole = new Deadline(socket, limits.adbCommandMs)) {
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
            close();
            throw new TvError(TvError.ADB_UNREACHABLE);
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

    @Override
    public void close() {
        Dialer.closeQuietly(socket);
    }
}
