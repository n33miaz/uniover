package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.TvApp;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import java.io.IOException;
import java.net.InetAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.function.BooleanSupplier;
import org.json.JSONException;
import org.json.JSONObject;

/** One connection to the remote control of the TV. A thread reads what the TV says; what it says is never logged. */
final class RemoteChannel implements AutoCloseable {

    /** What the TV said about this phone. */
    enum Answer {
        ACCEPTED,
        REFUSED,
        /** The TV ended the question, or failed, without anybody refusing. */
        GAVE_UP,
        /** The connection ended without a word. */
        CUT,
        /** Nothing yet: the question may be on the screen. */
        SILENT,
    }

    /** The name the TV shows and ties the permission to. Another name would make every TV ask again: it never changes. */
    static final String CLIENT_NAME = "UniOver Phone";
    private static final String PATH = "/api/v2/channels/samsung.remote.control?name=";
    private static final int TOKEN_MAX = 128;

    private final Socket plain;
    private final WebSocket socket;
    private final String certificate;
    private Answer answer = Answer.SILENT;
    private String token;
    /** The keyboard on the screen: open, closed or, with {@code null}, not told by the TV. */
    private Boolean keyboard;
    private boolean refusedCommand;
    private List<TvApp> apps;
    private boolean open = true;
    private Runnable whenClosed;
    /** Used only by the thread that sends commands. */
    private boolean announcedText;

    /** {@code pin} and {@code token} are {@code null} while pairing: the TV then asks "Allow" on the screen. */
    RemoteChannel(
        Dialer dialer,
        InetAddress address,
        String pin,
        String token,
        TvLimits limits,
        SamsungOptions options
    ) throws TvError {
        plain = dialer.open(address, options.remotePort, limits.connectMs);
        PinnedConnection secure = PinnedConnection.over(plain, pin, limits.exchangeMs);
        certificate = secure.certificate();
        try (Deadline whole = new Deadline(plain, limits.exchangeMs)) {
            String name = Base64.getEncoder().encodeToString(CLIENT_NAME.getBytes(StandardCharsets.UTF_8));
            String path = PATH + name + (token == null ? "" : "&token=" + URLEncoder.encode(token, "UTF-8"));
            String host = address.getHostAddress() + ":" + options.remotePort;
            socket = new WebSocket(secure.socket(), host, path, options.messageMax);
            secure.socket().setSoTimeout(limits.silenceMs / 2);
        } catch (IOException e) {
            Dialer.closeQuietly(plain);
            throw new TvError(TvError.UNREACHABLE);
        }
        Deadline.daemon(this::read, "tv-samsung-read").start();
    }

    String certificate() {
        return certificate;
    }

    /** The one this TV gave now, or {@code null}. */
    synchronized String token() {
        return token;
    }

    synchronized boolean isOpen() {
        return open;
    }

    /** Runs once, when the connection ends; at once if it already did. */
    void whenClosed(Runnable work) {
        synchronized (this) {
            if (open) {
                whenClosed = work;
                return;
            }
        }
        work.run();
    }

    // --- what the TV says -------------------------------------------------------------------------

    private void read() {
        try {
            while (true) {
                try {
                    handle(socket.next());
                } catch (SocketTimeoutException e) {
                    if (accepted() && !socket.stillThere()) {
                        break;
                    }
                }
            }
        } catch (IOException e) {
            // The end of the connection, whoever closed it.
        }
        end();
    }

    private synchronized boolean accepted() {
        return answer == Answer.ACCEPTED;
    }

    private synchronized void handle(String text) {
        JSONObject message;
        try {
            message = new JSONObject(text);
        } catch (JSONException e) {
            return;
        }
        String event = message.optString("event");
        if (answer == Answer.SILENT) {
            switch (event) {
                case "ms.channel.connect" -> {
                    JSONObject data = message.optJSONObject("data");
                    String given = data == null ? "" : data.optString("token");
                    token = given.isEmpty() || given.length() > TOKEN_MAX ? null : given;
                    answer = Answer.ACCEPTED;
                }
                case "ms.channel.unauthorized" -> answer = Answer.REFUSED;
                case "ms.channel.timeOut", "ms.error" -> answer = Answer.GAVE_UP;
                default -> {
                }
            }
        } else {
            switch (event) {
                case "ms.remote.imeStart", "ms.remote.imeUpdate" -> keyboard = true;
                case "ms.remote.imeEnd" -> keyboard = false;
                case "ms.error" -> refusedCommand = true;
                case "ed.installedApp.get" -> apps = SamsungApps.listed(message);
                default -> {
                }
            }
        }
        notifyAll();
    }

    /** Waits up to {@code ms} for the TV to say whether this phone may control it. */
    synchronized Answer answer(long ms) {
        waitFor(() -> answer != Answer.SILENT, ms);
        return answer == Answer.SILENT && !open ? Answer.CUT : answer;
    }

    /** Until {@code done}, the end of the connection or {@code ms}. Called with the lock of this channel. */
    private void waitFor(BooleanSupplier done, long ms) {
        long until = System.nanoTime() + ms * 1_000_000;
        try {
            for (
                long left = ms;
                open && !done.getAsBoolean() && left > 0;
                left = (until - System.nanoTime()) / 1_000_000
            ) {
                wait(left);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    // --- what the phone sends ---------------------------------------------------------------------

    void key(String name, String press) throws TvError {
        send(
            "ms.remote.control",
            Map.of("Cmd", press, "DataOfCmd", name, "Option", "false", "TypeOfRemote", "SendRemoteKey")
        );
    }

    /** The field in focus becomes {@code text}: the channel replaces the whole field, so repeating it changes nothing. */
    void text(String text, long answerMs) throws TvError {
        synchronized (this) {
            if (Boolean.FALSE.equals(keyboard)) {
                throw new TvError(TvError.TEXT_CHANGED);
            }
            refusedCommand = false;
        }
        if (!announcedText) {
            // Some models take the text only after this.
            send("ms.channel.emit", Map.of("event", "custom.remote.textReceived", "to", "broadcast"));
            announcedText = true;
        }
        String encoded = Base64.getEncoder().encodeToString(text.getBytes(StandardCharsets.UTF_8));
        send("ms.remote.control", Map.of("Cmd", encoded, "DataOfCmd", "base64", "TypeOfRemote", "SendInputString"));
        synchronized (this) {
            // Not every model tells about a keyboard that was open before this connection.
            waitFor(() -> keyboard != null || refusedCommand, answerMs);
            if (refusedCommand) {
                throw new TvError(TvError.UNSUPPORTED);
            }
            if (keyboard == null) {
                throw new TvError(TvError.UNCERTAIN);
            }
            if (!keyboard) {
                throw new TvError(TvError.TEXT_CHANGED);
            }
        }
    }

    /** The list the TV gives; empty when it gives none in {@code ms}. */
    List<TvApp> apps(long ms) throws TvError {
        synchronized (this) {
            apps = null;
        }
        send("ms.channel.emit", Map.of("event", "ed.installedApp.get", "to", "host"));
        synchronized (this) {
            waitFor(() -> apps != null, ms);
            return apps == null ? List.of() : apps;
        }
    }

    void launch(String app) throws TvError {
        JSONObject data = new JSONObject(Map.of("action_type", "NATIVE_LAUNCH", "appId", app, "metaTag", ""));
        send("ms.channel.emit", Map.of("event", "ed.apps.launch", "to", "host", "data", data));
    }

    /** Before the first byte a closed session is "not sent"; once the write began nobody knows, so it is uncertain. */
    private void send(String method, Map<String, Object> params) throws TvError {
        if (!isOpen()) {
            throw new TvError(TvError.UNREACHABLE);
        }
        try {
            socket.send(new JSONObject(Map.of("method", method, "params", new JSONObject(params))).toString());
        } catch (IOException e) {
            end();
            throw new TvError(TvError.UNCERTAIN);
        }
    }

    // --- the end ----------------------------------------------------------------------------------

    private void end() {
        Runnable work;
        synchronized (this) {
            open = false;
            work = whenClosed;
            whenClosed = null;
            notifyAll();
        }
        Dialer.closeQuietly(plain);
        if (work != null) {
            work.run();
        }
    }

    @Override
    public void close() {
        if (isOpen()) {
            socket.sayGoodbye();
        }
        end();
    }
}
