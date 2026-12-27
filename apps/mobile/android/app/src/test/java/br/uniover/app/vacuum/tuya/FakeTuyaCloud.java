package br.uniover.app.vacuum.tuya;

import br.uniover.app.vacuum.VacuumLimits;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/** The cloud of the maker on loopback. It checks each signature with its own code, by the published rule. */
public final class FakeTuyaCloud implements AutoCloseable {

    public static final String ID = "syntheticaccessid01";
    public static final String SECRET = "syntheticaccesssecret01";
    public static final String TOKEN = "synthetictoken01";
    public static final String TOKEN_PATH = "/v1.0/token?grant_type=1";
    public static final String DEVICE_PATH = "/v1.0/devices/" + FakeTuya.DEVICE;

    /** The first line and the headers of each request, in order. */
    public final List<String> requests = new CopyOnWriteArrayList<>();
    /** The path of each request, in order. */
    public final List<String> paths = new CopyOnWriteArrayList<>();
    /** The origins that the app meant to call. */
    public final List<String> origins = new CopyOnWriteArrayList<>();
    /** What a path answers in place of the right answer, headers included. */
    public final Map<String, String> answers = new HashMap<>();
    /** The answer of this path never ends: one more byte arrives all the time. */
    public volatile String endless;
    /** While it is not open, no answer leaves. */
    public volatile CountDownLatch gate = new CountDownLatch(0);
    public volatile String key = FakeTuya.KEY;
    private final ServerSocket server = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());

    public FakeTuyaCloud() throws IOException {
        Thread thread = new Thread(this::accept, "fake-tuya-cloud");
        thread.setDaemon(true);
        thread.start();
    }

    /** What the app uses, with every origin replaced by this server. */
    public TuyaCloud cloud(VacuumLimits limits) {
        return new TuyaCloud(limits, origin -> {
            origins.add(origin);
            return "http://127.0.0.1:" + server.getLocalPort();
        });
    }

    public static String http(String status, String body) {
        return "HTTP/1.1 " + status + "\r\nContent-Length: " + body.length() + "\r\nConnection: close\r\n\r\n" + body;
    }

    /** A refusal as the maker writes it. */
    public static String refusal(int code) {
        return http("200 OK", "{\"code\":" + code + ",\"msg\":\"sign invalid, permission deny\",\"success\":false,\"t\":1}");
    }

    private void accept() {
        while (true) {
            try {
                Socket socket = server.accept();
                Thread thread = new Thread(() -> serve(socket), "fake-tuya-cloud");
                thread.setDaemon(true);
                thread.start();
            } catch (IOException e) {
                return;
            }
        }
    }

    private void serve(Socket socket) {
        try (socket) {
            BufferedReader in = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
            StringBuilder head = new StringBuilder();
            Map<String, String> headers = new HashMap<>();
            for (String line = in.readLine(); line != null && !line.isEmpty(); line = in.readLine()) {
                head.append(line).append('\n');
                String[] parts = line.split(": ", 2);
                headers.put(parts[0].toLowerCase(Locale.ROOT), parts[parts.length - 1]);
            }
            String path = head.toString().split(" ")[1];
            requests.add(head.toString());
            paths.add(path);
            gate.await();
            OutputStream out = socket.getOutputStream();
            if (path.equals(endless)) {
                out.write("HTTP/1.1 200 OK\r\nX-Slow: ".getBytes(StandardCharsets.US_ASCII));
                while (true) {
                    out.write('a');
                    Thread.sleep(20);
                }
            }
            String answer = answers.get(path);
            out.write((answer == null ? right(path, headers) : answer).getBytes(StandardCharsets.UTF_8));
        } catch (Exception e) {
            // The app left.
        }
    }

    private String right(String path, Map<String, String> headers) throws GeneralSecurityException {
        boolean first = path.equals(TOKEN_PATH);
        if (!ID.equals(headers.get("client_id"))) {
            return refusal(1005);
        }
        String signed = ID + (first ? "" : TOKEN) + headers.get("t") + "GET\n" + empty() + "\n\n" + path;
        String sign = hex(hmac(signed)).toUpperCase(Locale.ROOT);
        if (!sign.equals(headers.get("sign")) || !"HMAC-SHA256".equals(headers.get("sign_method"))) {
            return refusal(1004);
        }
        if (first) {
            return right("\"access_token\":\"" + TOKEN + "\",\"expire_time\":7200");
        }
        if (!path.equals(DEVICE_PATH) || !TOKEN.equals(headers.get("access_token"))) {
            return refusal(1106);
        }
        return right("\"id\":\"" + FakeTuya.DEVICE + "\",\"local_key\":\"" + key + "\"");
    }

    private static String right(String result) {
        return http("200 OK", "{\"success\":true,\"t\":1,\"result\":{" + result + "}}");
    }

    private static String empty() throws GeneralSecurityException {
        return hex(MessageDigest.getInstance("SHA-256").digest());
    }

    private static byte[] hmac(String text) throws GeneralSecurityException {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(SECRET.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        return mac.doFinal(text.getBytes(StandardCharsets.UTF_8));
    }

    private static String hex(byte[] bytes) {
        StringBuilder text = new StringBuilder();
        for (byte one : bytes) {
            text.append(Character.forDigit((one >> 4) & 15, 16)).append(Character.forDigit(one & 15, 16));
        }
        return text.toString();
    }

    @Override
    public void close() throws IOException {
        gate.countDown();
        server.close();
    }
}
