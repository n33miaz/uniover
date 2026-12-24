package br.uniover.app.tv.roku;

import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvApp;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvState;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * A Roku that proved its serial. There is no lasting connection: each command is a request, and the session ends with the
 * first one that gets no answer.
 */
final class RokuLink implements TvLink {

    /** What the site knows the channels of a Roku by, their images included. */
    static final String APP_PREFIX = "roku.app.id";
    private static final Map<String, String> KEYS = Map.ofEntries(
        Map.entry("UP", "Up"),
        Map.entry("DOWN", "Down"),
        Map.entry("LEFT", "Left"),
        Map.entry("RIGHT", "Right"),
        Map.entry("OK", "Select"),
        Map.entry("BACK", "Back"),
        Map.entry("HOME", "Home"),
        Map.entry("MENU", "Info"),
        Map.entry("PLAY_PAUSE", "Play"),
        Map.entry("MEDIA_PREVIOUS", "InstantReplay"),
        Map.entry("VOLUME_UP", "VolumeUp"),
        Map.entry("VOLUME_DOWN", "VolumeDown"),
        Map.entry("MUTE", "VolumeMute"),
        Map.entry("CHANNEL_UP", "ChannelUp"),
        Map.entry("CHANNEL_DOWN", "ChannelDown")
    );
    private static final Set<String> VOLUME = Set.of("VOLUME_UP", "VOLUME_DOWN", "MUTE");
    /** They leave the field or type in it. */
    private static final Set<String> LEAVING = Set.of("OK", "BACK", "HOME");
    private static final Map<Direction, String> ACTIONS = Map.of(
        Direction.SHORT, "keypress",
        Direction.START_LONG, "keydown",
        Direction.END_LONG, "keyup"
    );

    private final RokuHttp http;
    private final PairedTv tv;
    private final boolean volume;
    private final int appMax;
    private final RokuText text;
    private final Runnable refused;
    private final Listener listener;
    private final AtomicBoolean open = new AtomicBoolean(true);

    /** {@code refused} runs when the Roku stops accepting the control by apps. */
    RokuLink(
        RokuHttp http,
        PairedTv tv,
        boolean volume,
        int appMax,
        RokuText text,
        Runnable refused,
        Listener listener
    ) {
        this.http = http;
        this.tv = tv;
        this.volume = volume;
        this.appMax = appMax;
        this.text = text;
        this.refused = refused;
        this.listener = listener;
        inFront(activeApp());
    }

    @Override
    public PairedTv tv() {
        return tv;
    }

    @Override
    public boolean isOpen() {
        return open.get();
    }

    // --- what the Roku says -------------------------------------------------------------------------

    /** Without it the control works the same. */
    private String activeApp() {
        try {
            List<TvApp> apps = apps("/query/active-app", "active-app");
            return apps.isEmpty() ? null : apps.get(0).id();
        } catch (TvError e) {
            return null;
        }
    }

    /** The Roku does not tell its power or its volume. */
    private void inFront(String app) {
        text.inApp(app);
        listener.onState(new TvState("unknown", app, null));
    }

    @Override
    public List<TvApp> apps() throws TvError {
        requireOpen();
        try {
            return apps("/query/apps", "apps");
        } catch (TvError e) {
            if (!TvError.FAILED.equals(e.code)) {
                end(e);
            }
            throw e;
        }
    }

    private List<TvApp> apps(String path, String root) throws TvError {
        RokuHttp.Answer answer = http.get(path);
        if (answer.status() == RokuHttp.FORBIDDEN) {
            throw new TvError(TvError.NOT_PAIRED);
        }
        List<RokuXml.Item> items = answer.status() == RokuHttp.OK ? RokuXml.read(answer.body(), root) : null;
        if (items == null) {
            throw new TvError(TvError.FAILED);
        }
        List<TvApp> apps = new ArrayList<>();
        for (RokuXml.Item item : items) {
            if (item.name().equals("app") && item.id() != null && !item.id().isEmpty() && item.id().length() <= appMax) {
                apps.add(new TvApp(APP_PREFIX + item.id(), item.text().substring(0, Math.min(appMax, item.text().length()))));
            }
        }
        return apps;
    }

    // --- what the phone sends -----------------------------------------------------------------------

    @Override
    public void key(String key, Direction direction) throws TvError {
        String name = KEYS.get(key);
        boolean isVolume = VOLUME.contains(key);
        if (name == null || (isVolume && !volume)) {
            throw new TvError(TvError.UNSUPPORTED);
        }
        if (LEAVING.contains(key)) {
            text.leave();
        }
        int status = post("/" + ACTIONS.get(direction) + "/" + name);
        // The volume may go to the TV by HDMI, and then a refusal says nothing about the Roku.
        if (!isVolume) {
            requireDone(status);
        }
    }

    @Override
    public void text(String wanted) throws TvError {
        RokuText.Edit edit = text.plan(wanted);
        boolean sent = false;
        try {
            for (int left = edit.erase(); left > 0; left--) {
                requireDone(post("/keypress/Backspace"));
                text.erased();
                sent = true;
            }
            for (int character : edit.insert()) {
                requireDone(post("/keypress/Lit_" + RokuHttp.encode(new String(Character.toChars(character)))));
                text.added(character);
                sent = true;
            }
        } catch (TvError e) {
            // Part of the change is already there: the whole text must not go by another way.
            throw sent ? new TvError(TvError.UNCERTAIN) : e;
        }
    }

    @Override
    public void launchApp(String app) throws TvError {
        if (!app.startsWith(APP_PREFIX)) {
            throw new TvError(TvError.INVALID);
        }
        requireDone(post("/launch/" + RokuHttp.encode(app.substring(APP_PREFIX.length()))));
        text.leave();
        inFront(app);
    }

    private int post(String path) throws TvError {
        requireOpen();
        try {
            int status = http.post(path);
            if (status == RokuHttp.FORBIDDEN) {
                throw new TvError(TvError.NOT_PAIRED);
            }
            return status;
        } catch (TvError e) {
            end(e);
            throw e;
        }
    }

    /** Refused by the Roku, and so not sent again. */
    private static void requireDone(int status) throws TvError {
        if (status < 200 || status > 299) {
            throw new TvError(TvError.FAILED);
        }
    }

    private void requireOpen() throws TvError {
        if (!open.get()) {
            throw new TvError(TvError.UNREACHABLE);
        }
    }

    // --- the end ------------------------------------------------------------------------------------

    private void end(TvError why) {
        if (open.compareAndSet(true, false)) {
            boolean forbidden = TvError.NOT_PAIRED.equals(why.code);
            if (forbidden) {
                refused.run();
            }
            listener.onClosed(forbidden ? why : null);
        }
    }

    @Override
    public void close() {
        open.set(false);
    }
}
