package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.Dialer;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import org.json.JSONArray;
import org.json.JSONObject;
import org.json.JSONTokener;

/** A Samsung TV on loopback: the remote control channel, the REST service, the renderer and SSDP. */
final class FakeSamsungTv implements AutoCloseable {

    enum Allow {
        ACCEPT,
        REFUSE,
        /** The question stays on the screen: see {@link #accept}. */
        SILENCE,
        GIVE_UP,
        CUT,
    }

    static final String TOKEN = "10203040";
    static final String DEVICE = "0a1b2c3d-0000-4000-8000-000000000001";
    static final String DUID = "\"duid\":\"uuid:" + DEVICE + "\",";
    static final String VOLUME_PATH = "/upnp/control/RenderingControl1";
    static final char[] PASSWORD = "not-a-secret".toCharArray();

    /** What happens when a connection has no token this TV knows. */
    volatile Allow allow = Allow.ACCEPT;
    volatile String knownToken = TOKEN;
    /** The token of the next accept. */
    volatile String givenToken = TOKEN;
    volatile String power = "on";
    /** Fields of the device besides the usual ones, each one ending with a comma. */
    volatile String identity = DUID;
    volatile boolean powerKeyWorks = true;
    /** An event sent right after the accept, or {@code null}. */
    volatile String firstEvent;
    /** The answer to a text, or {@code null}. */
    volatile String textAnswer;
    /** The answer to the list of apps, or {@code null}. */
    volatile String appsAnswer;
    volatile int volume = 17;
    /** Path of the plain HTTP services to the whole answer. */
    final Map<String, String> pages = new ConcurrentHashMap<>();
    /** The request line of each opening of the channel. */
    final BlockingQueue<String> openings = new LinkedBlockingQueue<>();
    /** The text messages of the phone. */
    final BlockingQueue<String> received = new LinkedBlockingQueue<>();
    /** The payload of each pong. */
    final BlockingQueue<String> pongs = new LinkedBlockingQueue<>();
    /** Method and path of each plain HTTP request. */
    final BlockingQueue<String> requests = new LinkedBlockingQueue<>();

    /** The channel of the inputs: what it does with a connection, whatever the token. */
    volatile Allow inputsAllow = Allow.ACCEPT;
    /**
     * What it answers to {@code get.extsources}, in the format published by a third party and not taken from a real TV.
     * {@code null}: nothing. {@link #SOURCES}: {@link #sources}, with {@link #source} as the current one.
     */
    volatile String sourcesAnswer = SOURCES;
    static final String SOURCES = "sources";
    /** {@code sourceId} and title. */
    volatile String[][] sources = {
        { "s/source.layer.tv@TV", "TV" },
        { "s/source.layer.hdmi@HDMI1", "Console" },
        { "s/source.layer.hdmi@HDMI3", "Player" },
    };
    volatile String source = "s/source.layer.hdmi@HDMI3";
    volatile String changeStatus = "ok";
    volatile boolean changes = true;
    /** Runs before each answer to {@code get.extsources}. */
    volatile Runnable beforeSources = () -> {};
    /** Runs when the phone left a connection of that channel. */
    volatile Runnable whenInputsLeft = () -> {};
    final BlockingQueue<String> inputsOpenings = new LinkedBlockingQueue<>();
    /** The id of each request of that channel, with the input of a change. */
    final BlockingQueue<String> inputsRequests = new LinkedBlockingQueue<>();

    private final List<Socket> inputsSessions = new CopyOnWriteArrayList<>();
    private final List<Socket> sessions = new CopyOnWriteArrayList<>();
    private final ServerSocket remote;
    private final ServerSocket rest;
    private final ServerSocket renderer = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());
    private final List<Thread> accepting;
    private final DatagramSocket ssdp = new DatagramSocket(0, InetAddress.getLoopbackAddress());

    interface Handler {
        void serve(Socket socket) throws Exception;
    }

    FakeSamsungTv(File keys) throws Exception {
        this(keys, new ServerSocket(0, 50, InetAddress.getLoopbackAddress()));
    }

    FakeSamsungTv(File keys, ServerSocket rest) throws Exception {
        this.rest = rest;
        KeyStore store = KeyStore.getInstance("JKS");
        try (InputStream in = new FileInputStream(keys)) {
            store.load(in, PASSWORD);
        }
        KeyManagerFactory factory = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        factory.init(store, PASSWORD);
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(factory.getKeyManagers(), null, null);
        remote = context.getServerSocketFactory().createServerSocket(0, 50, InetAddress.getLoopbackAddress());
        page("/api/v2/", null);
        page("/dmr", description(VOLUME_PATH));
        page(VOLUME_PATH, null);
        accepting = List.of(accept(remote, this::channel), accept(rest, this::http), accept(renderer, this::http));
        start(this::announce);
    }

    /** A certificate of its own, made by the JDK of the tests. */
    static File keys(File file) throws Exception {
        Process process = new ProcessBuilder(
            System.getProperty("java.home") + "/bin/keytool",
            "-genkeypair",
            "-alias",
            "tv",
            "-keyalg",
            "RSA",
            "-keysize",
            "2048",
            "-validity",
            "30",
            "-dname",
            "CN=Test TV",
            "-storetype",
            "JKS",
            "-keystore",
            file.getPath(),
            "-storepass",
            new String(PASSWORD),
            "-keypass",
            new String(PASSWORD)
        )
            .redirectErrorStream(true)
            .redirectOutput(new File(file.getPath() + ".log"))
            .start();
        if (!process.waitFor(60, TimeUnit.SECONDS) || process.exitValue() != 0) {
            throw new IOException("keytool failed");
        }
        return file;
    }

    void ports(SamsungOptions options) {
        options.remotePort = remote.getLocalPort();
        options.restPort = rest.getLocalPort();
        options.rendererPort = renderer.getLocalPort();
        options.ssdpPort = ssdp.getLocalPort();
        options.ssdpGroup = "127.0.0.1";
    }

    int rendererPort() {
        return renderer.getLocalPort();
    }

    static String description(String control) {
        return (
            "<?xml version=\"1.0\"?><root xmlns=\"urn:schemas-upnp-org:device-1-0\"><device><serviceList><service>" +
            "<serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType>" +
            "<controlURL>" +
            control +
            "</controlURL></service></serviceList></device></root>"
        );
    }

    /** {@code body} {@code null}: what the TV answers by itself at this path. */
    void page(String path, String body) {
        pages.put(path, body == null ? "" : answer("200 OK", body));
    }

    static String answer(String status, String body) {
        int length = body.getBytes(StandardCharsets.UTF_8).length;
        return "HTTP/1.1 " + status + "\r\nContent-Length: " + length + "\r\n\r\n" + body;
    }

    // --- plain HTTP -------------------------------------------------------------------------------

    private void http(Socket socket) throws Exception {
        InputStream in = new BufferedInputStream(socket.getInputStream());
        String[] head = head(in).split("\r\n");
        int length = 0;
        for (String line : head) {
            if (line.toLowerCase().startsWith("content-length:")) {
                length = Integer.parseInt(line.substring(15).trim());
            }
        }
        new DataInputStream(in).readFully(new byte[length]);
        String[] request = head[0].split(" ");
        requests.add(request[0] + " " + request[1]);
        String page = pages.get(request[1]);
        if (page == null) {
            page = answer("404 Not Found", "");
        } else if (page.isEmpty()) {
            page = answer("200 OK", request[1].equals(VOLUME_PATH) ? volumeAnswer() : about());
        }
        socket.getOutputStream().write(page.getBytes(StandardCharsets.UTF_8));
        socket.getOutputStream().flush();
    }

    private String about() {
        return (
            "{\"device\":{\"type\":\"Samsung SmartTV\",\"name\":\"[TV] Test\",\"wifiMac\":\"02:00:5e:10:20:30\"," +
            identity +
            "\"PowerState\":\"" +
            power +
            "\"}}"
        );
    }

    private String volumeAnswer() {
        return (
            "<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\"><s:Body><u:GetVolumeResponse " +
            "xmlns:u=\"urn:schemas-upnp-org:service:RenderingControl:1\"><CurrentVolume>" +
            volume +
            "</CurrentVolume></u:GetVolumeResponse></s:Body></s:Envelope>"
        );
    }

    /** Where SSDP says the description is, or {@code null} for a TV that does not answer it. */
    volatile String location;

    private void announce() {
        try {
            while (true) {
                DatagramPacket question = new DatagramPacket(new byte[2048], 2048);
                ssdp.receive(question);
                requests.add("SSDP");
                if (location != null) {
                    byte[] answer = ("HTTP/1.1 200 OK\r\nLOCATION: " + location + "\r\n\r\n").getBytes(
                        StandardCharsets.UTF_8
                    );
                    ssdp.send(new DatagramPacket(answer, answer.length, question.getSocketAddress()));
                }
            }
        } catch (IOException e) {
            // The test ended.
        }
    }

    // --- the channel ------------------------------------------------------------------------------

    private void channel(Socket socket) throws Exception {
        DataInputStream in = new DataInputStream(new BufferedInputStream(socket.getInputStream()));
        String head = head(in);
        String request = head.substring(0, head.indexOf("\r\n"));
        boolean inputs = request.contains("/channels/com.samsung.tv.mobilebff?");
        (inputs ? inputsOpenings : openings).add(request);
        String key = head.replaceAll("(?s).*Sec-WebSocket-Key: ([^\r]+)\r.*", "$1");
        byte[] hash = MessageDigest.getInstance("SHA-1").digest(
            (key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes(StandardCharsets.US_ASCII)
        );
        write(
            socket,
            (
                "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
                Base64.getEncoder().encodeToString(hash) +
                "\r\n\r\n"
            ).getBytes(StandardCharsets.US_ASCII)
        );
        if (inputs) {
            inputs(socket, in);
            return;
        }
        sessions.add(socket);
        if (knownToken != null && request.contains("&token=" + knownToken + " ")) {
            accept();
        } else {
            switch (allow) {
                case ACCEPT -> accept();
                case REFUSE -> say("{\"event\":\"ms.channel.unauthorized\"}");
                case GIVE_UP -> say("{\"event\":\"ms.channel.timeOut\"}");
                case CUT -> socket.close();
                case SILENCE -> say("{\"event\":\"ed.edenTV.update\"}");
            }
        }
        while (true) {
            String text = text(in);
            if (text != null) {
                message(text);
            }
        }
    }

    /** The next text of the phone, or {@code null} when it was another frame. */
    private String text(DataInputStream in) throws IOException {
        int first = in.readUnsignedByte();
        int length = in.readUnsignedByte();
        if ((length & 0x80) == 0) {
            throw new IOException("a client masks its frames");
        }
        length &= 0x7f;
        if (length == 126) {
            length = in.readUnsignedShort();
        }
        byte[] mask = new byte[4];
        in.readFully(mask);
        byte[] payload = new byte[length];
        in.readFully(payload);
        for (int i = 0; i < length; i++) {
            payload[i] ^= mask[i % 4];
        }
        String text = new String(payload, StandardCharsets.UTF_8);
        if (first == 0x8A) {
            pongs.add(text);
        }
        return first == 0x81 ? text : null;
    }

    private void inputs(Socket socket, DataInputStream in) throws Exception {
        inputsSessions.add(socket);
        switch (inputsAllow) {
            case ACCEPT -> frame(socket, 0x81, "{\"event\":\"ms.channel.connect\",\"data\":{\"id\":\"1\"}}");
            case REFUSE -> frame(socket, 0x81, "{\"event\":\"ms.channel.unauthorized\"}");
            case GIVE_UP -> frame(socket, 0x81, "{\"event\":\"ms.channel.timeOut\"}");
            case CUT -> frame(socket, 0x88, "");
            case SILENCE -> frame(socket, 0x81, "{\"event\":\"ed.edenTV.update\"}");
        }
        try {
            answerInputs(socket, in);
        } finally {
            whenInputsLeft.run();
        }
    }

    private void answerInputs(Socket socket, DataInputStream in) throws Exception {
        while (true) {
            String text = text(in);
            if (text == null) {
                continue;
            }
            JSONObject params = new JSONObject(text).getJSONObject("params");
            JSONObject asked = new JSONObject(params.getString("data"));
            String id = asked.getString("id");
            String input = asked.getJSONObject("params").optString("requestId");
            inputsRequests.add((id + " " + input).trim());
            frame(socket, 0x81, "{\"event\":\"/sec/tv/appdata/mobilebff\",\"data\":{\"id\":\"notify.update\",\"seqId\":\"0\"}}");
            if (input.isEmpty()) {
                beforeSources.run();
            }
            Object response;
            if (!input.isEmpty()) {
                response = new JSONObject().put("status", changeStatus);
                source = changes ? input : source;
            } else if (SOURCES.equals(sourcesAnswer)) {
                JSONArray list = new JSONArray();
                for (String[] one : sources) {
                    list.put(
                        new JSONObject()
                            .put("sourceId", one[0])
                            .put("title", one[1])
                            .put("currentSource", one[0].equals(source))
                            .put("another", 1)
                    );
                }
                response = list;
            } else if (sourcesAnswer != null) {
                response = new JSONTokener(sourcesAnswer).nextValue();
            } else {
                continue;
            }
            JSONObject data = new JSONObject().put("id", id).put("seqId", asked.getString("seqId")).put("response", response);
            frame(
                socket,
                0x81,
                new JSONObject().put("event", params.getString("event")).put("data", data.toString()).toString()
            );
        }
    }

    private void message(String text) throws IOException {
        received.add(text);
        if (text.contains("KEY_POWER") && powerKeyWorks) {
            power = "on".equals(power) ? "standby" : "on";
        }
        if (text.contains("SendInputString") && textAnswer != null) {
            say(textAnswer);
        }
        if (text.contains("ed.installedApp.get") && appsAnswer != null) {
            say("{\"event\":\"ms.remote.imeEnd\"}");
            say(appsAnswer);
        }
    }

    /** Somebody chose "Allow" on the screen, or the TV knows the token. */
    void accept() throws IOException {
        say("{\"event\":\"ms.channel.connect\",\"data\":{\"token\":\"" + givenToken + "\"}}");
        if (firstEvent != null) {
            say(firstEvent);
        }
    }

    void say(String text) throws IOException {
        frame(0x81, text);
    }

    void frame(int first, String text) throws IOException {
        frame(sessions.get(sessions.size() - 1), first, text);
    }

    private static void frame(Socket socket, int first, String text) throws IOException {
        byte[] payload = text.getBytes(StandardCharsets.UTF_8);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(first);
        if (payload.length < 126) {
            out.write(payload.length);
        } else {
            out.write(126);
            out.write(payload.length >> 8);
            out.write(payload.length);
        }
        out.write(payload);
        write(socket, out.toByteArray());
    }

    /** Ends the last session of the remote. */
    void cut() {
        Dialer.closeQuietly(sessions.get(sessions.size() - 1));
    }

    void raw(byte[] bytes) throws IOException {
        write(sessions.get(sessions.size() - 1), bytes);
    }

    // --- sockets ----------------------------------------------------------------------------------

    private static synchronized void write(Socket socket, byte[] bytes) throws IOException {
        OutputStream out = socket.getOutputStream();
        out.write(bytes);
        out.flush();
    }

    private static String head(InputStream in) throws IOException {
        StringBuilder head = new StringBuilder();
        while (head.indexOf("\r\n\r\n") < 0) {
            int next = in.read();
            if (next < 0) {
                throw new IOException("ended");
            }
            head.append((char) next);
        }
        return head.toString();
    }

    private static Thread start(Runnable work) {
        Thread thread = new Thread(work, "fake-samsung");
        thread.setDaemon(true);
        thread.start();
        return thread;
    }

    private static Thread accept(ServerSocket server, Handler handler) {
        return start(() -> {
            while (true) {
                Socket socket;
                try {
                    socket = server.accept();
                } catch (IOException e) {
                    return;
                }
                start(() -> {
                    try (socket) {
                        handler.serve(socket);
                    } catch (Exception e) {
                        // The phone closed the connection.
                    }
                });
            }
        });
    }

    /** Every remote that connected is gone. */
    boolean left() {
        return sessions.stream().allMatch(Socket::isClosed);
    }

    /** On Linux a closed port may still take a connection until the thread that waits for one leaves it. */
    @Override
    public void close() throws IOException, InterruptedException {
        remote.close();
        rest.close();
        renderer.close();
        ssdp.close();
        for (Thread thread : accepting) {
            thread.join();
        }
        for (Socket socket : sessions) {
            socket.close();
        }
        for (Socket socket : inputsSessions) {
            socket.close();
        }
    }
}
