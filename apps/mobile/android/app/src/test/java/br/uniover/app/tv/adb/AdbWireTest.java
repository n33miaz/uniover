package br.uniover.app.tv.adb;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/**
 * The bytes of the debugging protocol. The TV side is written before the app reads it, so no test depends on the order of
 * two threads. The expected bytes of the app are written out and not computed.
 */
public class AdbWireTest {

    private static final int CNXN = 0x4e584e43;
    private static final int AUTH = 0x48545541;
    private static final int OPEN = 0x4e45504f;
    private static final int OKAY = 0x59414b4f;
    private static final int CLSE = 0x45534c43;
    private static final int WRTE = 0x45545257;
    private static final int UNKNOWN = 0x434e5953;
    private static final int HEADER_BYTES = 24;
    private static final int PAYLOAD_MAX = 16 * 1024;
    private static final String HELLO = "434e584e" + "00000001" + "00400000" + "07000000" + "32020000" + "bcb1a7b1" + "686f73743a3a00";

    private final TvLimits limits = new TvLimits();
    private Socket phone;
    private Socket tv;

    @Before
    public void connectTheTwoEnds() throws IOException {
        try (ServerSocket server = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            phone = new Socket(server.getInetAddress(), server.getLocalPort());
            tv = server.accept();
        }
        tv.setSoTimeout(5_000);
    }

    @After
    public void closeTheTwoEnds() throws IOException {
        phone.close();
        tv.close();
    }

    @Test
    public void theHelloIsEncodedAsTheProtocolSays() throws Exception {
        send(packet(CNXN, 0x01000000, 4_096, new byte[0]));

        connect().close();

        assertArrayEquals(hex(HELLO), everythingThePhoneSent());
    }

    @Test
    public void theChecksumAddsTheBytesAsUnsigned() throws Exception {
        send(packet(CNXN, 0x01000000, 4_096, new byte[0]));
        send(packet(OKAY, 7, 1, new byte[0]));
        send(packet(CLSE, 7, 1, new byte[0]));

        try (AdbWire wire = connect()) {
            wire.shell("\u00e9");
        }

        String open = "4f50454e" + "01000000" + "00000000" + "09000000" + "be030000" + "b0afbab1" + "7368656c6c3ac3a900";
        String close = "434c5345" + "01000000" + "07000000" + "00000000" + "00000000" + "bcb3acba";
        assertArrayEquals(hex(HELLO + open + close), everythingThePhoneSent());
    }

    /** Newer TVs may leave the field empty, and the transport already checks the bytes. */
    @Test
    public void theChecksumOfTheTvIsNotCompared() throws Exception {
        send(packet(CNXN, 0x01000000, 4_096, new byte[0]));
        send(packet(OKAY, 7, 1, new byte[0]));
        byte[] output = packet(WRTE, 7, 1, ascii("ready"));
        ByteBuffer.wrap(output).order(ByteOrder.LITTLE_ENDIAN).putInt(16, 0);
        send(output);
        send(packet(CLSE, 7, 1, new byte[0]));

        try (AdbWire wire = connect()) {
            assertEquals("ready", wire.shell("status"));
        }
    }

    @Test
    public void aPayloadOfTheLongestSizeIsRead() throws Exception {
        send(packet(CNXN, 0x01000000, 4_096, new byte[0]));
        send(packet(OKAY, 7, 1, new byte[0]));
        send(packet(WRTE, 7, 1, filled(PAYLOAD_MAX)));
        send(packet(CLSE, 7, 1, new byte[0]));

        try (AdbWire wire = connect()) {
            assertEquals(PAYLOAD_MAX, wire.shell("status").length());
        }
    }

    /** The whole payload follows, so only the length can be what refuses it. */
    @Test
    public void aPayloadOneByteTooLongEndsTheCommand() throws Exception {
        send(packet(CNXN, 0x01000000, 4_096, new byte[0]));
        send(packet(OKAY, 7, 1, new byte[0]));
        send(packet(WRTE, 7, 1, filled(PAYLOAD_MAX + 1)));
        send(packet(CLSE, 7, 1, new byte[0]));

        assertShellFails();
    }

    @Test
    public void aGreetingTooLongIsRefused() throws Exception {
        send(packet(CNXN, 0x01000000, 4_096, filled(PAYLOAD_MAX + 1)));

        assertGreetingFails();
    }

    @Test
    public void aNegativeLengthIsRefused() throws Exception {
        byte[] greeting = packet(CNXN, 0x01000000, 4_096, new byte[0]);
        ByteBuffer.wrap(greeting).order(ByteOrder.LITTLE_ENDIAN).putInt(12, -1);
        send(greeting);

        assertGreetingFails();
    }

    @Test
    public void aWrongMagicIsRefused() throws Exception {
        byte[] greeting = packet(CNXN, 0x01000000, 4_096, new byte[0]);
        greeting[20] ^= 1;
        send(greeting);

        assertGreetingFails();
    }

    @Test
    public void aHeaderCutShortIsRefused() throws Exception {
        send(cut(packet(CNXN, 0x01000000, 4_096, new byte[0]), HEADER_BYTES - 1));
        tv.shutdownOutput();

        assertGreetingFails();
    }

    @Test
    public void aGreetingPayloadCutShortIsRefused() throws Exception {
        send(cut(packet(CNXN, 0x01000000, 4_096, ascii("device::")), HEADER_BYTES + 3));
        tv.shutdownOutput();

        assertGreetingFails();
    }

    @Test
    public void anOutputCutShortEndsTheCommand() throws Exception {
        send(packet(CNXN, 0x01000000, 4_096, new byte[0]));
        send(packet(OKAY, 7, 1, new byte[0]));
        send(cut(packet(WRTE, 7, 1, ascii("ready")), HEADER_BYTES + 2));
        tv.shutdownOutput();

        assertShellFails();
    }

    @Test
    public void aCommandThatIsNoGreetingIsRefused() throws Exception {
        send(packet(OKAY, 1, 1, new byte[0]));

        assertGreetingFails();
    }

    @Test
    public void anAuthThatIsNoTokenIsRefused() throws Exception {
        send(packet(AUTH, 2, 0, filled(20)));

        assertGreetingFails();
    }

    @Test
    public void aTokenOfTheWrongSizeIsRefused() throws Exception {
        send(packet(AUTH, 1, 0, filled(19)));

        assertGreetingFails();
    }

    @Test
    public void packetsOfNoUseToACommandAreSkipped() throws Exception {
        send(packet(CNXN, 0x01000000, 4_096, new byte[0]));
        send(packet(OKAY, 7, 1, new byte[0]));
        send(packet(WRTE, 8, 2, ascii("of another stream")));
        send(packet(CLSE, 0, 2, new byte[0]));
        send(packet(UNKNOWN, 7, 1, ascii("unknown")));
        send(packet(OPEN, 7, 1, ascii("shell:other")));
        send(packet(WRTE, 7, 1, ascii("ready")));
        send(packet(CLSE, 7, 1, new byte[0]));

        try (AdbWire wire = connect()) {
            assertEquals("ready", wire.shell("status"));
        }
    }

    @Test
    public void aCommandTheTvDoesNotOpenFails() throws Exception {
        send(packet(CNXN, 0x01000000, 4_096, new byte[0]));
        send(packet(CLSE, 0, 1, new byte[0]));

        assertShellFails();
    }

    @Test
    public void aFileTransferTheTvClosesFails() throws Exception {
        send(packet(CNXN, 0x01000000, 4_096, new byte[0]));
        send(packet(CLSE, 0, 1, new byte[0]));

        try (AdbWire wire = connect()) {
            TvError error = assertThrows(TvError.class, () -> wire.push(filled(4), "/data/local/tmp/example", 5_000));
            assertEquals(TvError.ADB_UNREACHABLE, error.code);
        }
    }

    /** The greeting here needs no key. */
    private AdbWire connect() throws TvError {
        return AdbWire.connect(phone, null, null, limits);
    }

    private void assertGreetingFails() {
        assertEquals(TvError.ADB_UNREACHABLE, assertThrows(TvError.class, this::connect).code);
    }

    private void assertShellFails() throws TvError {
        try (AdbWire wire = connect()) {
            assertEquals(TvError.ADB_UNREACHABLE, assertThrows(TvError.class, () -> wire.shell("status")).code);
        }
    }

    private void send(byte[] bytes) throws IOException {
        tv.getOutputStream().write(bytes);
    }

    /** Only after the wire closed: the end of its side ends the read. */
    private byte[] everythingThePhoneSent() throws IOException {
        ByteArrayOutputStream all = new ByteArrayOutputStream();
        DataInputStream in = new DataInputStream(tv.getInputStream());
        byte[] part = new byte[256];
        for (int read = in.read(part); read >= 0; read = in.read(part)) {
            all.write(part, 0, read);
        }
        return all.toByteArray();
    }

    private static byte[] packet(int command, int arg0, int arg1, byte[] data) {
        int sum = 0;
        for (byte part : data) {
            sum += part & 0xff;
        }
        return ByteBuffer.allocate(HEADER_BYTES + data.length)
            .order(ByteOrder.LITTLE_ENDIAN)
            .putInt(command)
            .putInt(arg0)
            .putInt(arg1)
            .putInt(data.length)
            .putInt(sum)
            .putInt(~command)
            .put(data)
            .array();
    }

    private static byte[] cut(byte[] packet, int length) {
        byte[] start = new byte[length];
        System.arraycopy(packet, 0, start, 0, length);
        return start;
    }

    private static byte[] filled(int length) {
        byte[] data = new byte[length];
        java.util.Arrays.fill(data, (byte) 'a');
        return data;
    }

    private static byte[] ascii(String text) {
        return text.getBytes(StandardCharsets.US_ASCII);
    }

    private static byte[] hex(String text) {
        byte[] bytes = new byte[text.length() / 2];
        for (int at = 0; at < bytes.length; at++) {
            bytes[at] = (byte) Integer.parseInt(text.substring(2 * at, 2 * at + 2), 16);
        }
        return bytes;
    }
}
