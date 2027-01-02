package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.TvApp;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import java.io.IOException;
import java.net.InetAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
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
        /** The TV ended the question without anybody answering it. */
        GAVE_UP,
        /** The TV told an error, which says nothing about this phone. */
        FAILED,
        /** The connection ended without a word. */
        CUT,
        /** Nothing yet: the question may be on the screen. */
        SILENT,
    }

    private static final String CHANNEL = "samsung.remote.control";
    private static final int TOKEN_MAX = 128;

    private final Socket plain;
    private final WebSocket socket;
    private final String certificate;
    private final long openedAt = System.nanoTime();
    /** When the TV answered about this phone, in {@link System#nanoTime}. */
    private long answeredAt;
    private Answer answer = Answer.SILENT;
    private String token;
    /** The keyboard on the screen: open, closed or, with {@code null}, not told by the TV. */
    private Boolean keyboard;
    /** The TV told an error that no text has told yet. It does not say which request the error answers. */
    private boolean refusedCommand;
    private List<TvApp> apps;
    private boolean open = true;
    private Runnable whenClosed;
    /** This connection already typed. Used only by the thread that sends commands. */
    private boolean announcedText;

    /** {@code pin} and {@code token} are {@code null} while pairing: the TV then asks "Allow" on the screen. */
    RemoteChannel(
        Dialer dialer,
        InetAddress address,
        String pin,
        String token,
        TvLimits limits,
        SamsungOptions options,
        TimeLeft left
    ) throws TvError {
        PinnedChannel channel = PinnedChannel.open(dialer, address, CHANNEL, pin, token, limits, options, left);
        plain = channel.plain();
        socket = channel.socket();
        certificate = channel.certificate();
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

    /** Whether the connection ended, or ends in the next {@code ms}. */
    synchronized boolean endsWithin(long ms) {
        waitFor(() -> false, ms);
        return !open;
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
                case "ms.channel.timeOut" -> answer = Answer.GAVE_UP;
                case "ms.error" -> answer = Answer.FAILED;
                default -> {
                }
            }
            answeredAt = System.nanoTime();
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

    /** Whether the TV refused this phone in less than {@code ms} after the opening. */
    synchronized boolean refusedWithin(long ms) {
        return answer == Answer.REFUSED && answeredAt - openedAt < ms * 1_000_000;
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
        key(name, press, TimeLeft.NO_LIMIT);
    }

    /** {@link TvError#EXPIRED} when {@code left} ends before the first byte: nothing was sent and the session goes on. */
    void key(String name, String press, TimeLeft left) throws TvError {
        send(
            "ms.remote.control",
            Map.of("Cmd", press, "DataOfCmd", name, "Option", "false", "TypeOfRemote", "SendRemoteKey"),
            left
        );
    }

    /**
     * The field in focus becomes {@code text}: the channel replaces the whole field, so repeating it changes nothing.
     * Only the first text of a connection waits up to {@code answerMs}: a TV silent until then may never tell.
     */
    void text(String text, long answerMs) throws TvError {
        boolean first = !announcedText;
        boolean lateRefusal;
        synchronized (this) {
            // Before the first text an error is of another request. Later it may refuse a text that already returned.
            lateRefusal = refusedCommand && !first;
            refusedCommand = false;
            if (Boolean.FALSE.equals(keyboard)) {
                throw new TvError(lateRefusal ? TvError.UNSUPPORTED : TvError.TEXT_CHANGED);
            }
        }
        if (first) {
            // Some models take the text only after this.
            send("ms.channel.emit", Map.of("event", "custom.remote.textReceived", "to", "broadcast"));
            announcedText = true;
        }
        String encoded = Base64.getEncoder().encodeToString(text.getBytes(StandardCharsets.UTF_8));
        send("ms.remote.control", Map.of("Cmd", encoded, "DataOfCmd", "base64", "TypeOfRemote", "SendInputString"));
        synchronized (this) {
            // Not every model tells about a keyboard that was open before this connection.
            waitFor(() -> keyboard != null || refusedCommand, first ? answerMs : 0);
            if (refusedCommand || lateRefusal) {
                refusedCommand = false;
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
        send(method, params, TimeLeft.NO_LIMIT);
    }

    private void send(String method, Map<String, Object> params, TimeLeft left) throws TvError {
        if (left.ended()) {
            throw new TvError(TvError.EXPIRED);
        }
        if (!isOpen()) {
            throw new TvError(TvError.UNREACHABLE);
        }
        boolean sent;
        try {
            sent = socket.send(new JSONObject(Map.of("method", method, "params", new JSONObject(params))).toString(), left);
        } catch (IOException e) {
            end();
            throw new TvError(TvError.UNCERTAIN);
        }
        if (!sent) {
            throw new TvError(TvError.EXPIRED);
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
