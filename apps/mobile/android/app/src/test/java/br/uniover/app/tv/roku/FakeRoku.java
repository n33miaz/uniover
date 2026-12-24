package br.uniover.app.tv.roku;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;

/** A Roku on loopback. Each path has its answer; a path without one is accepted when it is a command. */
final class FakeRoku implements AutoCloseable {

    interface Reply {
        void write(OutputStream out) throws IOException;
    }

    static final String SERIAL = "X000000TEST1";

    /** The commands received, in order. */
    final List<String> posts = new CopyOnWriteArrayList<>();
    /** Every request received, as {@code METHOD path}. */
    final List<String> requests = new CopyOnWriteArrayList<>();
    final Map<String, Reply> replies = new ConcurrentHashMap<>();
    private final ServerSocket server;
    private final Thread accepting = new Thread(this::accept, "fake-roku");

    FakeRoku() throws IOException {
        this(new ServerSocket(0, 50, InetAddress.getLoopbackAddress()));
    }

    FakeRoku(ServerSocket server) {
        this.server = server;
        info(SERIAL, "<is-tv>true</is-tv><ecp-setting-mode>enabled</ecp-setting-mode>");
        xml("/query/active-app", "<active-app><app id=\"837\">YouTube</app></active-app>");
        accepting.setDaemon(true);
        accepting.start();
    }

    int port() {
        return server.getLocalPort();
    }

    void info(String serial, String fields) {
        xml(
            "/query/device-info",
            "<device-info><serial-number>" +
                serial +
                "</serial-number><user-device-name>Sala de Teste</user-device-name>" +
                fields +
                "</device-info>"
        );
    }

    void xml(String path, String body) {
        replies.put(path, out -> out.write(answer("200 OK", body)));
    }

    void status(String path, String status) {
        replies.put(path, out -> out.write(answer(status, "")));
    }

    static byte[] answer(String status, String body) {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        return ("HTTP/1.1 " + status + "\r\nContent-Length: " + bytes.length + "\r\n\r\n" + body).getBytes(
            StandardCharsets.UTF_8
        );
    }

    private void accept() {
        while (true) {
            try {
                Socket socket = server.accept();
                Thread thread = new Thread(() -> serve(socket), "fake-roku");
                thread.setDaemon(true);
                thread.start();
            } catch (IOException e) {
                return;
            }
        }
    }

    private void serve(Socket socket) {
        try (socket) {
            BufferedReader in = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.US_ASCII));
            String first = in.readLine();
            if (first == null) {
                return;
            }
            for (String line = in.readLine(); line != null && !line.isEmpty(); line = in.readLine()) {
                // The headers do not matter here.
            }
            String[] request = first.split(" ");
            requests.add(request[0] + " " + request[1]);
            if (request[0].equals("POST")) {
                posts.add(request[1]);
            }
            Reply reply = replies.get(request[1]);
            if (reply != null) {
                reply.write(socket.getOutputStream());
            } else {
                socket.getOutputStream().write(answer(request[0].equals("POST") ? "200 OK" : "404 Not Found", ""));
            }
        } catch (IOException e) {
            // The phone ended the connection.
        }
    }

    /** On Linux a closed port may still take a connection until the thread that waits for one leaves it. */
    @Override
    public void close() throws IOException, InterruptedException {
        server.close();
        accepting.join();
    }
}
