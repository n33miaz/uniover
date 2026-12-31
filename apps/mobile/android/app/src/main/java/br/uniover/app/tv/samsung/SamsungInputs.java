package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvInput;
import br.uniover.app.tv.core.TvSessions;
import java.io.IOException;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The inputs of one session, by a channel of the TV that its maker does not document (ADR 0049). Each use opens a connection
 * of its own beside the remote control, only while that one is open, and sends the two messages of {@link Request} at most.
 * A TV that does not accept it is left alone until a new pairing; one that says nothing, until the app starts again.
 */
final class SamsungInputs implements AutoCloseable {

    /** In the data of the paired TV, which a new pairing replaces: {@link #LISTED}, {@link #REFUSED} or nothing. */
    static final String MARK = "inputs";
    static final String LISTED = "listed";
    static final String REFUSED = "refused";
    private static final String CHANNEL = "com.samsung.tv.mobilebff";
    private static final String EVENT = "/sec/tv/appdata/mobilebff";
    private static final Pattern ID = Pattern.compile("[A-Za-z0-9._:$-]{1,255}");
    private static final Pattern HDMI = Pattern.compile("HDMI([1-9][0-9]?)");

    private enum Request {
        LIST("get.extsources"),
        CHANGE("launch.extsource");

        final String id;

        Request(String id) {
            this.id = id;
        }
    }

    /** {@code sources}: the id of the TV for each input, by the id the page knows. */
    private record Sources(TvInput.Listed listed, Map<String, String> sources) {}

    /** The TV did not accept this phone in this channel, or may be asking on the screen. */
    private static final class Refused extends Exception {}

    private final PairedTv tv;
    private final InetAddress address;
    private final RemoteChannel remote;
    private final SamsungFamily family;
    private final SamsungOptions options;
    private volatile PinnedChannel channel;
    private volatile boolean ended;
    private int sequence;

    SamsungInputs(PairedTv tv, InetAddress address, RemoteChannel remote, SamsungFamily family) {
        this.tv = tv;
        this.address = address;
        this.remote = remote;
        this.family = family;
        options = family.options;
    }

    /** What the session reads by itself, once: only then the TV is known to list its inputs. */
    void learn() {
        try {
            list();
        } catch (TvError e) {
            // The button goes on opening the menu of the TV.
        }
    }

    TvInput.Listed list() throws TvError {
        return use(null);
    }

    void select(String id) throws TvError {
        use(id);
    }

    /** Reads the list and, with {@code wanted}, changes to that input of it. */
    private synchronized TvInput.Listed use(String wanted) throws TvError {
        checkSession();
        if (leftAlone()) {
            throw new TvError(TvError.UNSUPPORTED);
        }
        try {
            Sources now = read();
            checkSession();
            mark(now.listed().inputs().isEmpty() ? null : LISTED);
            if (wanted != null) {
                now.listed().find(wanted);
                change(wanted, now.sources().get(wanted));
            }
            return now.listed();
        } finally {
            hangUp();
        }
    }

    /** Before anything is answered, stored or sent for this session: once it ended, that is the only answer. */
    private void checkSession() throws TvError {
        if (ended || !remote.isOpen()) {
            throw new TvError(TvError.UNREACHABLE);
        }
    }

    // --- the channel ------------------------------------------------------------------------------

    private Sources read() throws TvError {
        try {
            if (!ended && remote.isOpen()) {
                String token = remote.token() == null ? tv.data().get(SamsungFamily.TOKEN) : remote.token();
                channel = PinnedChannel.open(
                    family.dialer, address, CHANNEL, remote.certificate(), token, family.limits, options, TimeLeft.NO_LIMIT
                );
            }
            // The session may have ended while this one was opening.
            if (ended || channel == null) {
                throw new TvError(TvError.UNREACHABLE);
            }
            waitAccept();
            try (Deadline whole = new Deadline(channel.plain(), options.inputsListMs)) {
                return ask();
            }
        } catch (Refused e) {
            hangUp();
            checkSession();
            mark(REFUSED);
        } catch (IOException | TvError e) {
            hangUp();
            if (ended || remote.endsWithin(options.inputsEndMs)) {
                throw new TvError(TvError.UNREACHABLE);
            }
            family.silentInputs.add(remote.certificate());
            mark(null);
        }
        throw new TvError(TvError.UNSUPPORTED);
    }

    private void waitAccept() throws IOException, Refused {
        long started = System.nanoTime();
        try (Deadline whole = new Deadline(channel.plain(), options.inputsAcceptMs)) {
            for (String event = ""; !"ms.channel.connect".equals(event); ) {
                event = next().optString("event");
                if ("ms.error".equals(event)) {
                    throw new Refused();
                }
            }
        } catch (IOException e) {
            boolean waited = System.nanoTime() - started >= options.inputsAcceptMs * 1_000_000;
            if (ended || !waited) {
                throw e;
            }
            hangUp();
            SamsungInfo info = family.info(address);
            if (info != null && SamsungInfo.OFF.equals(info.power())) {
                throw e;
            }
            throw new Refused();
        }
    }

    private JSONObject next() throws IOException, Refused {
        while (true) {
            try {
                JSONObject message = new JSONObject(channel.socket().next());
                String event = message.optString("event");
                if ("ms.channel.unauthorized".equals(event) || "ms.channel.timeOut".equals(event)) {
                    throw new Refused();
                }
                return message;
            } catch (SocketTimeoutException | JSONException e) {
                // Who called has a limit for the whole wait.
            }
        }
    }

    private String send(Request request, Map<String, String> params) throws IOException {
        String number = String.valueOf(++sequence);
        JSONObject data = new JSONObject(
            Map.of("version", "0.2", "id", request.id, "seqId", number, "params", new JSONObject(params))
        );
        JSONObject emitted = new JSONObject(Map.of("event", EVENT, "to", "host", "data", data.toString()));
        channel.socket().send(new JSONObject(Map.of("method", "ms.channel.emit", "params", emitted)).toString());
        return number;
    }

    /** Asks for the list and waits for it. A change sent before that the TV refuses meanwhile fails here. */
    private Sources ask() throws IOException, Refused, TvError {
        String number = send(Request.LIST, Map.of());
        while (true) {
            JSONObject data = data(next());
            String id = data.optString("id");
            if (Request.LIST.id.equals(id) && number.equals(data.optString("seqId", number))) {
                return sources(data.optJSONArray("response"));
            }
            JSONObject response = data.optJSONObject("response");
            if (Request.CHANGE.id.equals(id) && (response == null || !"ok".equals(response.optString("status")))) {
                throw new TvError(TvError.FAILED);
            }
        }
    }

    /** What a message of this channel carries, as an object or as its text; empty for any other message. */
    private static JSONObject data(JSONObject message) {
        JSONObject data = message.optJSONObject("data");
        try {
            data = data == null ? new JSONObject(message.optString("data")) : data;
        } catch (JSONException e) {
            return new JSONObject();
        }
        return EVENT.equals(message.optString("event")) ? data : new JSONObject();
    }

    /** Sent once. Only the list proves the change: the TV may answer "ok" and stay where it was. */
    private void change(String wanted, String source) throws TvError {
        checkSession();
        try (Deadline whole = new Deadline(channel.plain(), options.inputsConfirmMs)) {
            send(Request.CHANGE, Map.of("requestId", source));
            while (!wanted.equals(ask().listed().current())) {
                Thread.sleep(options.inputsPollMs);
            }
        } catch (IOException | Refused e) {
            throw new TvError(TvError.UNCERTAIN);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new TvError(TvError.UNCERTAIN);
        }
    }

    // --- the list ---------------------------------------------------------------------------------

    /** {@code items} {@code null}: an answer in another shape. The id is the connector, because the title changes. */
    private static Sources sources(JSONArray items) {
        Map<String, String> sources = new LinkedHashMap<>();
        List<TvInput> inputs = new ArrayList<>();
        String current = null;
        for (int i = 0; items != null && i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            String source = item != null && item.opt("sourceId") instanceof String text ? text : "";
            String id = source.substring(source.indexOf('@') + 1).split("/", 2)[0];
            if (!ID.matcher(id).matches() || (inputs.size() == TvInput.MAX && !sources.containsKey(id))) {
                continue;
            }
            if (sources.putIfAbsent(id, source) == null) {
                inputs.add(input(id, item.opt("title") instanceof String title ? title : null));
            }
            if ("true".equalsIgnoreCase(item.optString("currentSource"))) {
                current = id;
            }
        }
        return new Sources(new TvInput.Listed(inputs, current), sources);
    }

    private static TvInput input(String id, String title) {
        Matcher hdmi = HDMI.matcher(id);
        String kind = switch (id) {
            case "TV" -> "antenna";
            case "AV" -> "av";
            default -> hdmi.matches() ? "hdmi" : "other";
        };
        Integer number = "hdmi".equals(kind) ? Integer.valueOf(hdmi.group(1)) : null;
        return new TvInput(id, kind, number, TvSessions.cleanName(title));
    }

    // --- what is remembered -----------------------------------------------------------------------

    private boolean leftAlone() throws TvError {
        PairedTv now = family.tvs.get(tv.id());
        return (
            now == null ||
            REFUSED.equals(now.data().get(MARK)) ||
            family.silentInputs.contains(remote.certificate())
        );
    }

    private void mark(String value) {
        try {
            PairedTv now = family.tvs.get(tv.id());
            if (now != null && !Objects.equals(value, now.data().get(MARK))) {
                family.tvs.change(tv.id(), paired -> value == null ? paired.without(MARK) : paired.with(MARK, value));
            }
        } catch (TvError e) {
            if (REFUSED.equals(value)) {
                // Not on disk, but at least until the app starts again.
                family.silentInputs.add(remote.certificate());
            }
        }
    }

    /** One use at a time, and this is its end. */
    private void hangUp() {
        PinnedChannel open = channel;
        channel = null;
        if (open != null) {
            open.socket().sayGoodbye();
            Dialer.closeQuietly(open.plain());
        }
    }

    /** The session ended: a use in course ends too, and none starts any more. */
    @Override
    public void close() {
        ended = true;
        PinnedChannel open = channel;
        if (open != null) {
            Dialer.closeQuietly(open.plain());
        }
    }
}
