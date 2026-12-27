package br.uniover.app.climate.gree;

import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.SocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** A Gree unit on loopback, with its own encryption so that the one of the app is checked against another. */
public final class FakeGree implements AutoCloseable {

    public static final String MAC = "f4911e000001";
    public static final String KEY = "Ab3dEf6hIj9lMn0p";
    private static final byte[] NONCE = { 0x54, 0x40, 0x78, 0x44, 0x49, 0x67, 0x5a, 0x51, 0x6c, 0x5e, 0x63, 0x13 };

    /** The kind of each question received, in order. */
    public final List<String> asked = new CopyOnWriteArrayList<>();
    /** The parameters of each command. */
    public final List<JSONObject> commands = new CopyOnWriteArrayList<>();
    /** What the unit was told in the clear, as in its own network. */
    public final List<JSONObject> plain = new CopyOnWriteArrayList<>();
    /** The parameters of the unit. One that is missing is one it does not have. */
    public final Map<String, Object> columns = new ConcurrentHashMap<>();
    /** The kinds of question that get no answer. */
    public final List<String> silent = new CopyOnWriteArrayList<>();
    /** The kinds of question that another device answers, with the right content. */
    public final List<String> byAnother = new CopyOnWriteArrayList<>();
    /** The kinds of question whose answer waits for {@link #late}. */
    public final List<String> delayed = new CopyOnWriteArrayList<>();
    public final CountDownLatch late = new CountDownLatch(1);
    public volatile String key = KEY;
    public volatile String mac = MAC;
    public volatile int result = 200;
    /** Commands change nothing, as when the panel is locked. */
    public volatile boolean stuck;
    /** The newer encryption for everything but, in some units, the answer to a search. */
    private final boolean gcm;
    private final boolean gcmSearch;
    private final DatagramSocket socket;
    private final DatagramSocket another;

    public FakeGree() throws IOException {
        this(false, false);
    }

    public FakeGree(boolean gcm, boolean gcmSearch) throws IOException {
        this(gcm, gcmSearch, InetAddress.getLoopbackAddress(), 0);
    }

    public FakeGree(boolean gcm, boolean gcmSearch, InetAddress address, int port) throws IOException {
        this.gcm = gcm;
        this.gcmSearch = gcmSearch;
        socket = new DatagramSocket(port, address);
        another = new DatagramSocket(0, InetAddress.getByName("127.0.0.77"));
        columns.putAll(Map.of("Pow", 1, "Mod", 1, "SetTem", 22, "TemUn", 0, "WdSpd", 1, "TemSen", 67, "Quiet", 0, "Tur", 0));
        Thread thread = new Thread(this::serve, "fake-gree");
        thread.setDaemon(true);
        thread.start();
    }

    public int port() {
        return socket.getLocalPort();
    }

    private void serve() {
        while (true) {
            DatagramPacket question = new DatagramPacket(new byte[4096], 4096);
            try {
                socket.receive(question);
                String text = new String(question.getData(), 0, question.getLength(), StandardCharsets.UTF_8);
                answer(new JSONObject(text), question.getSocketAddress());
            } catch (IOException e) {
                return;
            } catch (Exception e) {
                asked.add("unreadable");
            }
        }
    }

    private void answer(JSONObject envelope, SocketAddress to) throws Exception {
        String kind = envelope.getString("t");
        if (kind.equals("scan")) {
            asked.add(kind);
            JSONObject device = new JSONObject().put("t", "dev").put("mac", mac).put("name", "Sala de Teste").put("ver", "V1.1.13");
            send(kind, seal(device, gcmSearch, generic(gcmSearch)), to);
            return;
        }
        if (kind.equals("wlan")) {
            asked.add(kind);
            plain.add(envelope);
            send(kind, new JSONObject().put("t", "ret").put("r", result), to);
            return;
        }
        if (envelope.has("tag") != gcm || !envelope.getString("tcid").equals(mac)) {
            asked.add("ignored");
            return;
        }
        JSONObject pack = open(envelope, envelope.getInt("i") == 1 ? generic(gcm) : key);
        kind = pack.getString("t");
        asked.add(kind);
        switch (kind) {
            case "bind" -> send(
                kind,
                seal(new JSONObject().put("t", "bindok").put("mac", mac).put("key", key).put("r", 200), gcm, generic(gcm)),
                to
            );
            case "status" -> send(kind, seal(status(pack.getJSONArray("cols")), gcm, key), to);
            case "cmd" -> send(kind, seal(command(pack), gcm, key), to);
            default -> throw new IllegalStateException(kind);
        }
    }

    private JSONObject status(JSONArray asked) throws JSONException {
        JSONArray names = new JSONArray();
        JSONArray values = new JSONArray();
        for (int i = 0; i < asked.length(); i++) {
            Object value = columns.get(asked.getString(i));
            if (value != null) {
                names.put(asked.getString(i));
                values.put(value);
            }
        }
        return new JSONObject().put("t", "dat").put("mac", mac).put("r", 200).put("cols", names).put("dat", values);
    }

    private JSONObject command(JSONObject pack) throws JSONException {
        JSONObject sent = new JSONObject();
        JSONArray names = pack.getJSONArray("opt");
        for (int i = 0; i < names.length(); i++) {
            sent.put(names.getString(i), pack.getJSONArray("p").get(i));
            if (!stuck && result == 200) {
                columns.put(names.getString(i), pack.getJSONArray("p").get(i));
            }
        }
        commands.add(sent);
        return new JSONObject().put("t", "res").put("mac", mac).put("r", result).put("opt", names).put("p", pack.getJSONArray("p"));
    }

    private void send(String kind, JSONObject answer, SocketAddress to) throws Exception {
        if (silent.contains(kind)) {
            return;
        }
        if (delayed.contains(kind)) {
            late.await();
        }
        byte[] bytes = answer.toString().getBytes(StandardCharsets.UTF_8);
        (byAnother.contains(kind) ? another : socket).send(new DatagramPacket(bytes, bytes.length, to));
    }

    private static String generic(boolean gcm) {
        return gcm ? "{yxAHAY_Lm6pbC/<" : "a3K8Bx%2r8Y7#xDh";
    }

    private JSONObject seal(JSONObject pack, boolean gcm, String key) throws Exception {
        JSONObject envelope = new JSONObject().put("t", "pack").put("i", 0).put("uid", 0).put("cid", mac).put("tcid", "app");
        byte[] sealed = cipher(gcm, Cipher.ENCRYPT_MODE, key).doFinal(pack.toString().getBytes(StandardCharsets.UTF_8));
        int end = gcm ? sealed.length - 16 : sealed.length;
        if (gcm) {
            envelope.put("tag", Base64.getEncoder().encodeToString(Arrays.copyOfRange(sealed, end, sealed.length)));
        }
        return envelope.put("pack", Base64.getEncoder().encodeToString(Arrays.copyOf(sealed, end)));
    }

    private static JSONObject open(JSONObject envelope, String key) throws Exception {
        boolean gcm = envelope.has("tag");
        byte[] pack = Base64.getDecoder().decode(envelope.getString("pack"));
        byte[] tag = gcm ? Base64.getDecoder().decode(envelope.getString("tag")) : new byte[0];
        byte[] all = Arrays.copyOf(pack, pack.length + tag.length);
        System.arraycopy(tag, 0, all, pack.length, tag.length);
        return new JSONObject(new String(cipher(gcm, Cipher.DECRYPT_MODE, key).doFinal(all), StandardCharsets.UTF_8));
    }

    private static Cipher cipher(boolean gcm, int mode, String key) throws Exception {
        Cipher cipher = Cipher.getInstance(gcm ? "AES/GCM/NoPadding" : "AES/ECB/PKCS5Padding");
        SecretKeySpec secret = new SecretKeySpec(key.getBytes(StandardCharsets.US_ASCII), "AES");
        if (gcm) {
            cipher.init(mode, secret, new GCMParameterSpec(128, NONCE));
            cipher.updateAAD("qualcomm-test".getBytes(StandardCharsets.US_ASCII));
        } else {
            cipher.init(mode, secret);
        }
        return cipher;
    }

    @Override
    public void close() {
        late.countDown();
        socket.close();
        another.close();
    }
}
