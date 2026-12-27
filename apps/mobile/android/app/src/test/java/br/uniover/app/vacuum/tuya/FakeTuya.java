package br.uniover.app.vacuum.tuya;

import java.io.DataInputStream;
import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.zip.CRC32;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * A Tuya robot on loopback, with its own messages and encryption so that the ones of the app are checked against others. It
 * announces itself all the time, as a real one does.
 */
public final class FakeTuya implements AutoCloseable {

    public static final String DEVICE = "synthetic0device0a1b2";
    public static final String KEY = "Synthetic+Key#01";
    public static final String KNOWN = "kljjvealoaepeysi";
    public static final int READ = 10;
    public static final int COMMAND = 7;
    private static final int PUSH = 8;

    /** The points of each command, in order. */
    public final List<JSONObject> commands = new CopyOnWriteArrayList<>();
    /** How many connections were opened. */
    public final List<String> connections = new CopyOnWriteArrayList<>();
    /** The points of the robot. One that is missing is one it does not tell. */
    public final Map<String, Object> points = new ConcurrentHashMap<>();
    /** What is wrong with the answer to each kind of message. */
    public final Map<Integer, Fault> faults = new ConcurrentHashMap<>();
    public final CountDownLatch late = new CountDownLatch(1);
    public volatile String key = KEY;
    private String version = "3.3";
    private String product = KNOWN;
    private final InetAddress address;
    private final ServerSocket server;
    private final DatagramSocket voice;
    private final ScheduledExecutorService announcing = Executors.newSingleThreadScheduledExecutor();

    public enum Fault {
        /** No answer, with the connection open. */
        SILENT,
        /** The answer waits for {@link #late}. */
        LATE,
        /** The connection ends in the middle of the answer. */
        CUT,
        WRONG_CHECKSUM,
        /** The answer says that it is longer than any message is. */
        HUGE,
        /** The length that the answer says is negative. */
        NEGATIVE,
        /** The robot does not take it. */
        REFUSED,
        /** It opens with the key and is not a state. */
        NO_STATE,
        /** It opens with the key and is JSON nested without end. */
        DEEP,
    }

    public FakeTuya(int announcedTo) throws IOException {
        this(announcedTo, InetAddress.getLoopbackAddress(), 0);
    }

    public FakeTuya(int announcedTo, InetAddress address, int port) throws IOException {
        this.address = address;
        server = new ServerSocket(port, 50, address);
        voice = new DatagramSocket(0, address);
        points.putAll(Map.of("1", false, "2", false, "5", "charging", "6", 42, "7", 31, "8", 87, "9", "normal", "10", "low"));
        points.putAll(Map.of("28", 0, "17", 9000, "32", "of the maker"));
        Thread thread = new Thread(this::accept, "fake-tuya");
        thread.setDaemon(true);
        thread.start();
        announcing.scheduleWithFixedDelay(() -> announce(announcedTo), 0, 20, TimeUnit.MILLISECONDS);
    }

    public int port() {
        return server.getLocalPort();
    }

    /** When it returns, nothing else is announced as before. A {@code null} version: nothing is announced at all. */
    public synchronized void announceAs(String newVersion, String newProduct) {
        version = newVersion;
        product = newProduct;
    }

    private synchronized void announce(int port) {
        if (version == null) {
            return;
        }
        try {
            byte[] message = announcement(version, DEVICE, product);
            voice.send(new DatagramPacket(message, message.length, InetAddress.getLoopbackAddress(), port));
        } catch (Exception e) {
            // Nobody is listening now.
        }
    }

    // --- announcements ------------------------------------------------------------------------------

    static byte[] body(String version, String device, String product) throws JSONException {
        JSONObject fields = new JSONObject().put("ip", "192.168.0.77").put("gwId", device).put("productKey", product);
        return bytes(fields.put("version", version).toString());
    }

    static byte[] announcement(String version, String device, String product) throws Exception {
        byte[] body = body(version, device, product);
        return switch (version) {
            case "3.1" -> frame(0, 0x13, 0, body);
            case "3.5" -> frame6699(body);
            default -> frame(0, 0x13, 0, ecb(Cipher.ENCRYPT_MODE, shared(), body));
        };
    }

    static byte[] shared() throws GeneralSecurityException {
        return MessageDigest.getInstance("MD5").digest(bytes("yGAdlopoPVldABfn"));
    }

    static byte[] frame6699(byte[] payload) throws GeneralSecurityException {
        ByteBuffer header = ByteBuffer.allocate(18).putInt(0x6699).putShort((short) 0).putInt(0).putInt(0x13).putInt(payload.length + 28);
        byte[] nonce = bytes("synthetic-12");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(shared(), "AES"), new GCMParameterSpec(128, nonce));
        cipher.updateAAD(header.array(), 4, 14);
        byte[] sealed = cipher.doFinal(payload);
        return ByteBuffer.allocate(34 + sealed.length).put(header.array()).put(nonce).put(sealed).putInt(0x9966).array();
    }

    // --- connections --------------------------------------------------------------------------------

    private void accept() {
        while (true) {
            try {
                Socket socket = server.accept();
                connections.add("tcp");
                Thread thread = new Thread(() -> serve(socket), "fake-tuya");
                thread.setDaemon(true);
                thread.start();
            } catch (IOException e) {
                return;
            }
        }
    }

    private void serve(Socket socket) {
        try (socket) {
            DataInputStream in = new DataInputStream(socket.getInputStream());
            while (true) {
                byte[] header = new byte[16];
                in.readFully(header);
                ByteBuffer fields = ByteBuffer.wrap(header);
                fields.getInt();
                int sequence = fields.getInt();
                int command = fields.getInt();
                byte[] rest = new byte[fields.getInt()];
                in.readFully(rest);
                if (!Arrays.equals(frame(sequence, command, null, Arrays.copyOf(rest, rest.length - 8)), join(header, rest))) {
                    throw new IOException("not a message");
                }
                answer(socket, sequence, command, Arrays.copyOf(rest, rest.length - 8));
            }
        } catch (Exception e) {
            // The app left, or sent what this robot does not read.
        }
    }

    private void answer(Socket socket, int sequence, int command, byte[] payload) throws Exception {
        byte[] reply;
        if (command == READ) {
            JSONObject question = open(payload);
            if (question != null && !(DEVICE.equals(question.getString("gwId")) && question.getString("t").matches("\\d+"))) {
                throw new IOException("a question for another device");
            }
            // With another key the robot answers all the same, and only its own key opens that.
            reply = seal(new JSONObject().put("devId", DEVICE).put("dps", new JSONObject(points)).toString());
        } else if (command == COMMAND) {
            if (!new String(payload, 0, 15, StandardCharsets.ISO_8859_1).equals("3.3" + "\0".repeat(12))) {
                throw new IOException("a command without its header");
            }
            JSONObject sent = open(Arrays.copyOfRange(payload, 15, payload.length));
            if (!DEVICE.equals(sent.getString("devId"))) {
                throw new IOException("a command for another device");
            }
            commands.add(sent.getJSONObject("dps"));
            if (faults.get(command) != Fault.REFUSED) {
                for (var names = sent.getJSONObject("dps").keys(); names.hasNext(); ) {
                    String name = names.next();
                    points.put(name, sent.getJSONObject("dps").get(name));
                }
            }
            reply = new byte[0];
        } else {
            throw new IOException("another command");
        }
        Fault fault = faults.get(command);
        if (fault == Fault.SILENT) {
            return;
        }
        if (fault == Fault.LATE) {
            late.await();
        }
        if (fault == Fault.NO_STATE) {
            reply = seal("json obj data unvalid");
        } else if (fault == Fault.DEEP) {
            reply = seal("{\"dps\":" + "[".repeat(12_000));
        }
        byte[] message = frame(sequence, command, fault == Fault.REFUSED ? 1 : 0, reply);
        if (fault == Fault.WRONG_CHECKSUM) {
            message[message.length - 6] ^= 1;
        } else if (fault == Fault.HUGE || fault == Fault.NEGATIVE) {
            ByteBuffer.wrap(message).putInt(12, fault == Fault.HUGE ? Integer.MAX_VALUE : -1);
        }
        // The robot also says by itself what changed, before or after it answers.
        socket.getOutputStream().write(frame(0, PUSH, 0, join(bytes("3.3" + "\0".repeat(12)), seal("{\"dps\":{\"6\":43}}"))));
        socket.getOutputStream().write(message, 0, fault == Fault.CUT ? message.length - 5 : message.length);
        if (fault == Fault.CUT) {
            socket.close();
        }
    }

    private byte[] seal(String text) throws GeneralSecurityException {
        return ecb(Cipher.ENCRYPT_MODE, bytes(key), bytes(text));
    }

    private JSONObject open(byte[] sealed) {
        try {
            return new JSONObject(new String(ecb(Cipher.DECRYPT_MODE, bytes(key), sealed), StandardCharsets.UTF_8));
        } catch (JSONException | GeneralSecurityException e) {
            return null;
        }
    }

    // --- bytes --------------------------------------------------------------------------------------

    static byte[] bytes(String text) {
        return text.getBytes(StandardCharsets.UTF_8);
    }

    static byte[] ecb(int mode, byte[] key, byte[] data) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance("AES/ECB/PKCS5Padding");
        cipher.init(mode, new SecretKeySpec(key, "AES"));
        return cipher.doFinal(data);
    }

    private static byte[] join(byte[] first, byte[] second) {
        return ByteBuffer.allocate(first.length + second.length).put(first).put(second).array();
    }

    /** {@code code}: only a device sends one. */
    static byte[] frame(int sequence, int command, Integer code, byte[] payload) {
        int length = payload.length + (code == null ? 8 : 12);
        ByteBuffer frame = ByteBuffer.allocate(16 + length).putInt(0x55aa).putInt(sequence).putInt(command).putInt(length);
        if (code != null) {
            frame.putInt(code);
        }
        frame.put(payload);
        CRC32 sum = new CRC32();
        sum.update(frame.array(), 0, frame.position());
        return frame.putInt((int) sum.getValue()).putInt(0xaa55).array();
    }

    @Override
    public void close() throws IOException {
        late.countDown();
        announcing.shutdownNow();
        voice.close();
        server.close();
    }
}
