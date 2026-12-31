package br.uniover.app.tv.roku;

import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvApp;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvInput;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvState;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * A Roku that proved its serial. There is no lasting connection: each command is a request, and the session ends with the
 * first one that gets no answer.
 */
final class RokuLink implements TvLink {

    /** What the site knows the channels of a Roku by, their images included. */
    static final String APP_PREFIX = "roku.app.id";
    /** The inputs of a Roku that is a TV are among its apps. */
    private static final Pattern INPUT = Pattern.compile("tvinput\\.([a-z]+)([0-9]{0,2})[A-Za-z0-9._-]{0,40}");
    private static final Map<String, String> INPUT_KINDS = Map.of("hdmi", "hdmi", "cvbs", "av", "av", "av", "dtv", "antenna");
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
    private final RokuOptions options;
    private final int appMax;
    private final RokuText text;
    private final Runnable refused;
    private final Listener listener;
    /** The app in front and the power, as last told. */
    private String front;
    private String power;
    private final AtomicBoolean open = new AtomicBoolean(true);

    /** {@code refused} runs when the Roku stops accepting the control by apps. {@code front}: its {@link #activeApp}. */
    RokuLink(
        RokuHttp http,
        PairedTv tv,
        RokuInfo info,
        RokuOptions options,
        int appMax,
        RokuText text,
        Runnable refused,
        Listener listener,
        String front
    ) {
        this.http = http;
        this.tv = tv;
        this.volume = info.reachesVolume();
        this.options = options;
        this.appMax = appMax;
        this.text = text;
        this.refused = refused;
        this.listener = listener;
        power = power(info);
        inFront(front);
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

    /** {@code null} when the Roku does not tell: without it the control works the same. */
    static String activeApp(RokuHttp http, int appMax) {
        try {
            List<TvApp> apps = apps(http, "/query/active-app", "active-app", appMax);
            return apps.isEmpty() ? null : apps.get(0).id();
        } catch (TvError e) {
            return null;
        }
    }

    private void inFront(String app) {
        text.inApp(app);
        front = app;
        tell();
    }

    /** The Roku does not tell its volume. */
    private void tell() {
        listener.onState(new TvState(power, front, null));
    }

    private static String power(RokuInfo info) {
        return switch (info.power()) {
            case ON -> "on";
            case STANDBY -> "off";
            default -> "unknown";
        };
    }

    /** The {@link RokuInfo#mode} now. What it says of the power is told. */
    private String mode(RokuHttp http) throws TvError {
        RokuInfo info = RokuInfo.read(http);
        if (info.blocked()) {
            throw new TvError(TvError.NOT_PAIRED);
        }
        power = power(info);
        tell();
        return info.mode();
    }

    @Override
    public List<TvApp> apps() throws TvError {
        requireOpen();
        try {
            return apps(http, "/query/apps", "apps", appMax);
        } catch (TvError e) {
            if (!TvError.FAILED.equals(e.code)) {
                end(e);
            }
            throw e;
        }
    }

    private static List<TvApp> apps(RokuHttp http, String path, String root, int appMax) throws TvError {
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

    @Override
    public TvInput.Listed inputs() throws TvError {
        List<TvInput> inputs = new ArrayList<>();
        for (TvApp app : apps()) {
            String id = app.id().substring(APP_PREFIX.length());
            Matcher parts = INPUT.matcher(id);
            if (parts.matches() && inputs.size() < TvInput.MAX) {
                int number = parts.group(2).isEmpty() ? 0 : Integer.parseInt(parts.group(2));
                String name = app.name().substring(0, Math.min(TvInput.NAME_MAX, app.name().length()));
                inputs.add(
                    new TvInput(
                        id,
                        INPUT_KINDS.getOrDefault(parts.group(1), "other"),
                        number == 0 ? null : number,
                        name.isEmpty() ? null : name
                    )
                );
            }
        }
        String front = inputs.isEmpty() ? null : activeApp(http, appMax);
        String current = front == null ? null : front.substring(APP_PREFIX.length());
        return new TvInput.Listed(inputs, inputs.stream().anyMatch(input -> input.id().equals(current)) ? current : null);
    }

    @Override
    public void selectInput(String input) throws TvError {
        launchApp(APP_PREFIX + inputs().find(input).id());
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

    /**
     * The key only turns on, so a Roku that is already turning on is not turned off by it. Waits until the Roku is on. An end
     * of the time is uncertain even without the key, because the request already sent a wake packet.
     */
    @Override
    public void powerOn(TimeLeft left) throws TvError {
        try {
            turnOn(left);
        } catch (TvError e) {
            boolean unsent = TvError.EXPIRED.equals(e.code) || TvError.UNREACHABLE.equals(e.code);
            throw unsent && left.ended() ? new TvError(TvError.UNCERTAIN) : e;
        }
    }

    private void turnOn(TimeLeft left) throws TvError {
        requireOpen();
        RokuHttp http = this.http.within(left);
        String mode;
        try {
            mode = mode(http);
        } catch (TvError e) {
            end(e);
            throw e;
        }
        if (mode.isEmpty() || mode.equals(RokuInfo.POWER_ON)) {
            return;
        }
        // The key may go to the TV by HDMI, so a refusal says nothing: the mode does.
        post(http, "/keypress/PowerOn");
        long until = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(left.atMost(options.powerOnMs()));
        while (open.get() && System.nanoTime() < until && !left.ended()) {
            try {
                if (mode(http).equals(RokuInfo.POWER_ON)) {
                    return;
                }
            } catch (TvError e) {
                // The key was sent: an error here would send it again, and the next command tells if the Roku left.
            }
            try {
                Thread.sleep(left.atMost(options.powerOnGapMs()));
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }
    }

    private int post(String path) throws TvError {
        return post(http, path);
    }

    private int post(RokuHttp http, String path) throws TvError {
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

    /** A request that its own time stopped says nothing of the Roku. */
    private void end(TvError why) {
        if (!TvError.EXPIRED.equals(why.code) && open.compareAndSet(true, false)) {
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
