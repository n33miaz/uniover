package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvApp;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvInput;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvState;
import java.net.InetAddress;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.CancellationException;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.UnaryOperator;

/** A session the TV accepted. Commands go by the channel; the power, the apps and the volume by the services beside it. */
final class SamsungLink implements TvLink {

    private final PairedTv tv;
    private final InetAddress address;
    private final RemoteChannel channel;
    private final SamsungFamily family;
    private final SamsungVolume volume;
    /** {@code null} with the option off. */
    private final SamsungInputs inputs;
    private final SamsungOptions options;
    private final Listener listener;
    private final ScheduledExecutorService side = Executors.newSingleThreadScheduledExecutor(work ->
        Deadline.daemon(work, "tv-samsung-side")
    );
    private TvState state = TvState.UNKNOWN;
    private ScheduledFuture<?> reading;
    /** The reading that waits is the one after the keys, and more keys came since it was asked. */
    private boolean settling;
    private boolean pressedAgain;
    private long followLeftMs;
    /** What the TV said when the session opened. Only the side thread uses it. */
    private String mac;

    SamsungLink(PairedTv tv, InetAddress address, RemoteChannel channel, SamsungFamily family, Listener listener) {
        this.tv = tv;
        this.address = address;
        this.channel = channel;
        this.family = family;
        this.listener = listener;
        options = family.options;
        volume = family.volume(address);
        inputs = options.inputs ? new SamsungInputs(tv, address, channel, family) : null;
        side.execute(() -> {
            volume.opened();
            SamsungInfo now = family.info(address);
            if (now != null) {
                mac = now.mac();
                power(now.power());
            }
        });
        followLeftMs = options.volumeFollowForMs;
        readVolumeIn(0, true);
        channel.whenClosed(() -> {
            side.shutdownNow();
            if (inputs != null) {
                inputs.close();
            }
            listener.onClosed(null);
        });
    }

    @Override
    public PairedTv tv() {
        return tv;
    }

    @Override
    public boolean isOpen() {
        return channel.isOpen();
    }

    @Override
    public void kept() {
        if (inputs != null) {
            Deadline.daemon(inputs::learn, "tv-samsung-inputs").start();
        }
        try {
            side.execute(this::learnMac);
        } catch (RejectedExecutionException e) {
            // The session ended.
        }
    }

    /** Only a TV that is on tells where its wake packet goes, so one paired without it, or with another, learns it here. */
    private void learnMac() {
        if (mac == null || mac.equalsIgnoreCase(tv.mac()) || family.tvs == null) {
            return;
        }
        try {
            family.tvs.change(tv.id(), now -> now.withMac(mac));
        } catch (TvError e) {
            // The next session tries again.
        }
    }

    private void power(String power) {
        if (SamsungInfo.OFF.equals(power)) {
            volume.slept();
            synchronized (this) {
                followLeftMs = 0;
            }
        }
        change(now -> new TvState(power, now.app(), now.volume()));
    }

    private void change(UnaryOperator<TvState> next) {
        TvState now;
        synchronized (this) {
            now = next.apply(state);
            if (now.equals(state)) {
                return;
            }
            state = now;
        }
        listener.onState(now);
    }

    // --- volume -----------------------------------------------------------------------------------

    /**
     * One reading at a time. The one after a key ({@code settled}) goes before any other; a burst of keys shares it and
     * gets one more at the end. Of two others, the sooner counts.
     */
    private synchronized void readVolumeIn(long ms, boolean settled) {
        if (reading != null && !reading.isDone()) {
            if (settling) {
                pressedAgain |= settled;
                return;
            }
            if (!settled && reading.getDelay(TimeUnit.MILLISECONDS) <= ms) {
                return;
            }
            reading.cancel(false);
        }
        settling = settled;
        try {
            reading = side.schedule(this::readVolume, ms, TimeUnit.MILLISECONDS);
        } catch (RejectedExecutionException e) {
            // The session ended.
        }
    }

    private void readVolume() {
        boolean settled;
        synchronized (this) {
            // From here on a key asks for another reading.
            reading = null;
            settled = settling && !pressedAgain;
            if (pressedAgain) {
                pressedAgain = false;
                settling = false;
                readVolumeIn(options.volumeSettleMs, true);
            }
        }
        Integer level = volume.read();
        if (level != null) {
            Integer shown = volume.level.good(level, settled) ? level : null;
            change(now -> new TvState(now.power(), now.app(), shown));
            followVolume();
            return;
        }
        Long wait = volume.retryIn();
        if (wait != null) {
            readVolumeIn(wait, false);
        } else {
            // Nothing else is asked before the next use: an old number would be a guess.
            change(now -> new TvState(now.power(), now.app(), null));
        }
    }

    /** The volume may also change by the TV's own remote. */
    private synchronized void followVolume() {
        if (followLeftMs > 0) {
            followLeftMs -= options.volumeFollowMs;
            readVolumeIn(options.volumeFollowMs, false);
        }
    }

    private synchronized void used() {
        followLeftMs = options.volumeFollowForMs;
        if (volume.known() && (reading == null || reading.isDone())) {
            followVolume();
        }
    }

    // --- commands ---------------------------------------------------------------------------------

    @Override
    public void key(String key, Direction direction) throws TvError {
        String name = SamsungKeys.name(key);
        if (name == null) {
            throw new TvError(TvError.UNSUPPORTED);
        }
        boolean isVolume = SamsungKeys.VOLUME.contains(key);
        if (isVolume && !"MUTE".equals(key) && direction != Direction.END_LONG) {
            volume.level.pressed("VOLUME_UP".equals(key));
        }
        channel.key(
            name,
            switch (direction) {
                case SHORT -> "Click";
                case START_LONG -> "Press";
                case END_LONG -> "Release";
            }
        );
        if (isVolume) {
            readVolumeIn(options.volumeSettleMs, true);
        }
        if (!SamsungKeys.POWER.equals(name)) {
            used();
        }
    }

    @Override
    public void text(String text) throws TvError {
        channel.text(text, options.textAnswerMs);
        used();
    }

    /**
     * The button is a toggle: it is pressed once, only on a TV that says it is on, and never again to insist. A TV may
     * take some seconds to say that it is off, and another press meanwhile would turn it on again.
     */
    @Override
    public String powerOff() throws TvError {
        SamsungInfo now = toldPower(TimeLeft.NO_LIMIT);
        if (now != null) {
            power(now.power());
            if (SamsungInfo.OFF.equals(now.power())) {
                return "already_off";
            }
        }
        Long pressed = family.powerPresses.get(address);
        if (pressed != null && System.nanoTime() - pressed < options.powerRepeatMs * 1_000_000) {
            throw new TvError(TvError.UNCERTAIN);
        }
        if (now == null) {
            // Nothing was sent.
            throw new TvError(TvError.UNREACHABLE);
        }
        try {
            channel.key(SamsungKeys.POWER, "Click");
        } catch (TvError e) {
            if (TvError.UNCERTAIN.equals(e.code)) {
                family.powerPresses.put(address, System.nanoTime());
            }
            throw e;
        }
        family.powerPresses.put(address, System.nanoTime());
        long until = System.nanoTime() + family.limits.powerOffConfirmMs * 1_000_000;
        try {
            while (System.nanoTime() < until) {
                Thread.sleep(options.powerPollMs);
                now = family.info(address);
                if (now != null && SamsungInfo.OFF.equals(now.power())) {
                    power(SamsungInfo.OFF);
                    return "off";
                }
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        return "sent";
    }

    /**
     * The same toggle: pressed once, only on a TV that has just said that it is off, and not again while that press may still
     * be turning it on. A TV that this phone is turning off gets the time to finish. Without a word about the power nothing
     * is pressed. A button that did not leave in time is uncertain too, because the request already sent a wake packet.
     */
    @Override
    public void powerOn(TimeLeft left) throws TvError {
        if (leftMs(family.powerOnPresses.get(address), options.powerOnRepeatMs) > 0) {
            return;
        }
        long rest = leftMs(family.powerPresses.get(address), options.powerRepeatMs);
        if (rest >= left.ms()) {
            return;
        }
        try {
            left.rest(rest);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return;
        }
        if (left.ended()) {
            return;
        }
        SamsungInfo now = toldPower(left);
        if (now == null) {
            return;
        }
        power(now.power());
        if (!SamsungInfo.OFF.equals(now.power()) || left.ended()) {
            return;
        }
        try {
            channel.key(SamsungKeys.POWER, "Click", left);
        } catch (TvError e) {
            if (TvError.UNCERTAIN.equals(e.code)) {
                family.powerOnPresses.put(address, System.nanoTime());
            }
            throw TvError.EXPIRED.equals(e.code) ? new TvError(TvError.UNCERTAIN) : e;
        }
        family.powerOnPresses.put(address, System.nanoTime());
    }

    private static long leftMs(Long pressed, long ms) {
        return pressed == null ? 0 : Math.max(0, ms - TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - pressed));
    }

    /** What the TV says before the button, asked a few times; {@code null} when it does not tell its power. */
    private SamsungInfo toldPower(TimeLeft left) {
        try {
            for (int read = 1; ; read++) {
                SamsungInfo now = family.info(address, left);
                if (now != null && !"unknown".equals(now.power())) {
                    return now;
                }
                if (read >= options.powerReads || left.ended()) {
                    return null;
                }
                Thread.sleep(left.atMost(options.powerPollMs));
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return null;
        }
    }

    @Override
    public List<TvApp> apps() throws TvError {
        List<TvApp> listed = channel.apps(options.appListMs);
        return listed.isEmpty() ? knownApps() : listed;
    }

    private List<TvApp> knownApps() {
        ExecutorService probes = Executors.newFixedThreadPool(options.appProbes, work ->
            Deadline.daemon(work, "tv-samsung-app")
        );
        List<Callable<TvApp>> questions = new ArrayList<>();
        for (String id : SamsungApps.KNOWN) {
            questions.add(() ->
                SamsungApps.installed(id, family.http.get(address, options.restPort, SamsungApps.PATH + id))
            );
        }
        List<TvApp> apps = new ArrayList<>();
        try {
            for (Future<TvApp> answer : probes.invokeAll(questions, options.appListMs, TimeUnit.MILLISECONDS)) {
                TvApp app = finished(answer);
                if (app != null) {
                    apps.add(app);
                }
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } finally {
            probes.shutdownNow();
        }
        return apps;
    }

    private static TvApp finished(Future<TvApp> answer) throws InterruptedException {
        try {
            return answer.get();
        } catch (ExecutionException | CancellationException e) {
            return null;
        }
    }

    /** By REST and, when the TV refuses it there or was not reached, by the channel. An uncertain request is not repeated. */
    @Override
    public void launchApp(String app) throws TvError {
        used();
        try {
            if (family.http.send(address, options.restPort, "POST", SamsungApps.PATH + app, Map.of(), "").ok()) {
                return;
            }
        } catch (TvError e) {
            if (!TvError.UNREACHABLE.equals(e.code)) {
                throw e;
            }
        }
        channel.launch(app);
    }

    // --- inputs -----------------------------------------------------------------------------------

    @Override
    public boolean listsInputsAside() {
        return inputs != null;
    }

    @Override
    public TvInput.Listed inputs() throws TvError {
        return inputs == null ? TvLink.super.inputs() : inputs.list();
    }

    @Override
    public void selectInput(String input) throws TvError {
        if (inputs == null) {
            TvLink.super.selectInput(input);
        } else {
            inputs.select(input);
        }
    }

    @Override
    public void close() {
        channel.close();
    }
}
