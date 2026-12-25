package br.uniover.app.tv.adb;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TvLimits;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.math.BigInteger;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.LongSupplier;

/** The debugging port of a TV on loopback: it checks the signature with its own arithmetic and answers fixed commands. */
public final class FakeAdbd implements AutoCloseable {

    /** What the person does with the notice. */
    public enum Person {
        ALLOWS,
        ALLOWS_ONCE,
        REFUSES,
        IGNORES,
    }

    /** A TV that answers by what was done to it, and not from a fixed table. */
    public interface Machine {
        Answer shell(String command);
    }

    public record Answer(boolean ok, String text) {}

    public static final String SERIAL_COMMAND = "getprop ro.serialno";
    /** Turns off the end of a permission that is not used, and reads it back. */
    public static final String KEEP_COMMAND = "settings put global adb_allowed_connection_time 0";
    public static final String KEPT_COMMAND = "settings get global adb_allowed_connection_time";
    /** What the app adds to a command to learn how it ended. The lists of this class do not show it. */
    private static final String STATUS = "; echo uniover_exit=$?";
    private static final int CNXN = 0x4e584e43;
    private static final int AUTH = 0x48545541;
    private static final int OPEN = 0x4e45504f;
    private static final int OKAY = 0x59414b4f;
    private static final int CLSE = 0x45534c43;
    private static final int WRTE = 0x45545257;
    /** The start of a PKCS #1 block with a SHA-1 digest (RFC 8017, 9.2). */
    private static final byte[] SHA1 = {
        0x30, 0x21, 0x30, 0x09, 0x06, 0x05, 0x2b, 0x0e, 0x03, 0x02, 0x1a, 0x05, 0x00, 0x04, 0x14,
    };

    /** The moduli of the keys the TV keeps. */
    public final Set<BigInteger> keys = Collections.synchronizedSet(new HashSet<>());
    /** Every command, in order, the read of the serial included. */
    public final List<String> commands = new CopyOnWriteArrayList<>();
    public final Map<String, String> answers = new ConcurrentHashMap<>();
    public final Map<String, Runnable> effects = new ConcurrentHashMap<>();
    public final AtomicInteger connections = new AtomicInteger();
    /** How many times the notice appeared. */
    public final AtomicInteger notices = new AtomicInteger();
    public volatile Person person = Person.ALLOWS;
    /** The TV lets the connection in at once and writes the key on its disk this much later. */
    public volatile long keepsAfterMs;
    /** The bytes of one piece of output. */
    public volatile int piece = 4_096;
    /** This command never ends its output. */
    public volatile String endless;
    /** This command says nothing. */
    public volatile String mute;
    /** The connection ends after the first piece of this command. */
    public volatile String cut;
    /** The commands that end with an error status. */
    public final Set<String> failing = ConcurrentHashMap.newKeySet();
    public volatile Machine machine;
    /** What was pushed, by path. */
    public final Map<String, byte[]> files = new ConcurrentHashMap<>();
    /** Every file that began to arrive, in order. */
    public final List<String> pushes = new CopyOnWriteArrayList<>();
    public volatile boolean refusesPush;
    /** The connection ends when this many bytes of a file arrived; 0: never. */
    public volatile int cutPushAt;
    private final List<Socket> open = new CopyOnWriteArrayList<>();
    private final ServerSocket server;
    private final Thread accepting;

    public FakeAdbd() throws IOException {
        this(new ServerSocket(0, 10, InetAddress.getLoopbackAddress()));
    }

    FakeAdbd(ServerSocket server) {
        this.server = server;
        answers.put(SERIAL_COMMAND, "TV000TEST01\r\n");
        answers.put(KEEP_COMMAND, "");
        answers.put(KEPT_COMMAND, "0\r\n");
        accepting = thread(() -> {
            while (true) {
                Socket socket = server.accept();
                // Every message goes out in two parts, which would wait for each other.
                socket.setTcpNoDelay(true);
                connections.incrementAndGet();
                open.add(socket);
                thread(() -> {
                    try (socket) {
                        serve(socket);
                    }
                });
            }
        });
    }

    public int port() {
        return server.getLocalPort();
    }

    /** What the app uses, with a key of the tests, talking to this port. */
    public AdbTvs client(Dialer dialer, PairedTvs tvs, TvLimits limits, LongSupplier clock) {
        return new AdbTvs(dialer, SoftwareKey::get, tvs, limits, clock, port());
    }

    /** What ran, without the read of the serial and the setting that keeps the permission. */
    public List<String> ran() {
        List<String> own = List.of(SERIAL_COMMAND, KEEP_COMMAND, KEPT_COMMAND);
        return commands.stream().filter(command -> !own.contains(command)).toList();
    }

    private interface Risky {
        void run() throws Exception;
    }

    private static Thread thread(Risky work) {
        Thread thread = new Thread(() -> {
            try {
                work.run();
            } catch (Exception e) {
                // The other side left or the test ended.
            }
        });
        thread.setDaemon(true);
        thread.start();
        return thread;
    }

    private record Packet(int command, int arg0, int arg1, byte[] data) {}

    private static Packet read(Socket socket) throws IOException {
        byte[] header = new byte[24];
        DataInputStream in = new DataInputStream(socket.getInputStream());
        in.readFully(header);
        ByteBuffer fields = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN);
        int command = fields.getInt();
        int arg0 = fields.getInt();
        int arg1 = fields.getInt();
        byte[] data = new byte[fields.getInt()];
        in.readFully(data);
        int sum = 0;
        for (byte part : data) {
            sum += part & 0xff;
        }
        if (fields.getInt() != sum || fields.getInt() != ~command) {
            throw new IOException("bad packet");
        }
        return new Packet(command, arg0, arg1, data);
    }

    private static void write(Socket socket, int command, int arg0, int arg1, byte[] data) throws IOException {
        int sum = 0;
        for (byte part : data) {
            sum += part & 0xff;
        }
        ByteBuffer packet = ByteBuffer.allocate(24 + data.length).order(ByteOrder.LITTLE_ENDIAN);
        packet.putInt(command).putInt(arg0).putInt(arg1).putInt(data.length).putInt(sum).putInt(~command).put(data);
        OutputStream out = socket.getOutputStream();
        // In two parts, as a network may deliver it.
        out.write(packet.array(), 0, 10);
        out.flush();
        out.write(packet.array(), 10, packet.capacity() - 10);
    }

    private void serve(Socket socket) throws Exception {
        Packet hello = read(socket);
        if (hello.command() != CNXN || !text(hello.data()).startsWith("host::")) {
            throw new IOException("no hello");
        }
        if (!authenticate(socket)) {
            return;
        }
        write(socket, CNXN, 0x01000000, 4_096, "device::ro.product.name=test;\0".getBytes(StandardCharsets.UTF_8));
        while (true) {
            Packet packet = read(socket);
            if (packet.command() == OPEN && text(packet.data()).equals("sync:")) {
                sync(socket, packet);
            } else if (packet.command() == OPEN) {
                shell(socket, packet);
            }
        }
    }

    private boolean authenticate(Socket socket) throws Exception {
        while (true) {
            byte[] token = new byte[20];
            new SecureRandom().nextBytes(token);
            write(socket, AUTH, 1, 0, token);
            Packet answer = read(socket);
            if (answer.arg0() == 2) {
                synchronized (keys) {
                    if (keys.stream().anyMatch(key -> signed(key, token, answer.data()))) {
                        return true;
                    }
                }
            } else {
                notices.incrementAndGet();
                BigInteger key = modulus(answer.data());
                switch (person) {
                    case ALLOWS -> {
                        if (keepsAfterMs == 0) {
                            keys.add(key);
                        } else {
                            thread(() -> {
                                Thread.sleep(keepsAfterMs);
                                keys.add(key);
                            });
                        }
                        return true;
                    }
                    case ALLOWS_ONCE -> {
                        return true;
                    }
                    case REFUSES -> {
                        // Another token.
                    }
                    case IGNORES -> socket.getInputStream().read();
                }
            }
        }
    }

    static boolean signed(BigInteger modulus, byte[] token, byte[] signature) {
        byte[] expected = new byte[256];
        Arrays.fill(expected, (byte) 0xff);
        expected[0] = 0;
        expected[1] = 1;
        int digest = expected.length - token.length;
        System.arraycopy(token, 0, expected, digest, token.length);
        System.arraycopy(SHA1, 0, expected, digest - SHA1.length, SHA1.length);
        expected[digest - SHA1.length - 1] = 0;
        BigInteger opened = new BigInteger(1, signature).modPow(BigInteger.valueOf(65_537), modulus);
        return opened.equals(new BigInteger(1, expected));
    }

    /** Reads a key as the TV does: the length in words, a constant, the modulus from its last byte, R squared, the exponent. */
    static BigInteger modulus(byte[] line) throws IOException {
        String text = text(line);
        ByteBuffer key = ByteBuffer.wrap(Base64.getDecoder().decode(text.split(" ")[0])).order(ByteOrder.LITTLE_ENDIAN);
        int words = key.getInt();
        int constant = key.getInt();
        BigInteger modulus = number(key);
        BigInteger square = number(key);
        BigInteger word = BigInteger.ONE.shiftLeft(32);
        boolean right =
            words == 64 &&
            key.getInt() == 65_537 &&
            !key.hasRemaining() &&
            line[line.length - 1] == 0 &&
            modulus.multiply(BigInteger.valueOf(constant)).add(BigInteger.ONE).mod(word).signum() == 0 &&
            BigInteger.ONE.shiftLeft(4_096).mod(modulus).equals(square);
        if (!right) {
            throw new IOException("bad key");
        }
        return modulus;
    }

    private static BigInteger number(ByteBuffer from) {
        byte[] bytes = new byte[256];
        for (int at = bytes.length - 1; at >= 0; at--) {
            bytes[at] = from.get();
        }
        return new BigInteger(1, bytes);
    }

    private static String text(byte[] data) {
        String text = new String(data, StandardCharsets.UTF_8);
        return text.endsWith("\0") ? text.substring(0, text.length() - 1) : text;
    }

    /** The sync service (AOSP, {@code SYNC.TXT}): {@code SEND}, {@code DATA} and {@code DONE}, cut anywhere in packets. */
    private void sync(Socket socket, Packet opened) throws IOException {
        int id = 40 + commands.size();
        write(socket, OKAY, id, opened.arg0(), new byte[0]);
        ByteArrayOutputStream left = new ByteArrayOutputStream();
        ByteArrayOutputStream file = new ByteArrayOutputStream();
        String path = null;
        while (true) {
            Packet packet = read(socket);
            if (packet.command() == CLSE) {
                return;
            }
            if (packet.command() != WRTE) {
                continue;
            }
            if (packet.data().length > 4_096) {
                throw new IOException("longer than this TV accepts");
            }
            write(socket, OKAY, id, opened.arg0(), new byte[0]);
            left.write(packet.data());
            ByteBuffer bytes = ByteBuffer.wrap(left.toByteArray()).order(ByteOrder.LITTLE_ENDIAN);
            while (bytes.remaining() >= 8) {
                bytes.mark();
                byte[] kind = new byte[4];
                bytes.get(kind);
                int length = bytes.getInt();
                String name = new String(kind, StandardCharsets.US_ASCII);
                boolean carries = name.equals("SEND") || name.equals("DATA");
                if (carries && bytes.remaining() < length) {
                    bytes.reset();
                    break;
                }
                byte[] data = new byte[carries ? length : 0];
                bytes.get(data);
                switch (name) {
                    case "SEND" -> {
                        path = new String(data, StandardCharsets.UTF_8).split(",")[0];
                        pushes.add(path);
                        if (refusesPush) {
                            write(socket, WRTE, id, opened.arg0(), message("FAIL", "no space"));
                        }
                    }
                    case "DATA" -> {
                        file.write(data);
                        if (cutPushAt > 0 && file.size() >= cutPushAt) {
                            socket.close();
                            return;
                        }
                    }
                    case "DONE" -> {
                        if (!refusesPush) {
                            files.put(path, file.toByteArray());
                            write(socket, WRTE, id, opened.arg0(), message("OKAY", ""));
                        }
                    }
                    default -> {
                        // QUIT.
                    }
                }
            }
            byte[] rest = new byte[bytes.remaining()];
            bytes.get(rest);
            left.reset();
            left.write(rest);
        }
    }

    private static byte[] message(String kind, String text) {
        byte[] data = text.getBytes(StandardCharsets.UTF_8);
        return ByteBuffer.allocate(8 + data.length)
            .order(ByteOrder.LITTLE_ENDIAN)
            .put(kind.getBytes(StandardCharsets.US_ASCII))
            .putInt(data.length)
            .put(data)
            .array();
    }

    private void shell(Socket socket, Packet opened) throws IOException {
        String whole = text(opened.data()).substring("shell:".length());
        boolean asksStatus = whole.endsWith(STATUS);
        String command = asksStatus ? whole.substring(0, whole.length() - STATUS.length()) : whole;
        commands.add(command);
        int id = 40 + commands.size();
        write(socket, OKAY, id, opened.arg0(), new byte[0]);
        if (command.equals(mute)) {
            return;
        }
        effects.getOrDefault(command, () -> {}).run();
        Answer answer = machine == null || answers.containsKey(command)
            ? new Answer(!failing.contains(command), answers.getOrDefault(command, ""))
            : machine.shell(command);
        String status = asksStatus ? "uniover_exit=" + (answer.ok() ? 0 : 1) + "\n" : "";
        byte[] output = (answer.text() + status).getBytes(StandardCharsets.UTF_8);
        for (int at = 0; at < output.length || command.equals(endless); at += piece) {
            int from = command.equals(endless) ? 0 : at;
            write(socket, WRTE, id, opened.arg0(), Arrays.copyOfRange(output, from, Math.min(output.length, from + piece)));
            if (command.equals(cut)) {
                socket.close();
                return;
            }
            if (read(socket).command() != OKAY) {
                return;
            }
        }
        write(socket, CLSE, id, opened.arg0(), new byte[0]);
    }

    /** On Linux a closed port may still take a connection until the thread that waits for one leaves it. */
    @Override
    public void close() throws IOException, InterruptedException {
        server.close();
        accepting.join();
        for (Socket socket : open) {
            socket.close();
        }
    }
}
