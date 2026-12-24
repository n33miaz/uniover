package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvApp;
import br.uniover.app.tv.core.TvError;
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
    private final SamsungOptions options;
    private final Listener listener;
    private final ScheduledExecutorService side = Executors.newSingleThreadScheduledExecutor(work ->
        Deadline.daemon(work, "tv-samsung-side")
    );
    private TvState state = TvState.UNKNOWN;
    private ScheduledFuture<?> reading;

    SamsungLink(PairedTv tv, InetAddress address, RemoteChannel channel, SamsungFamily family, Listener listener) {
        this.tv = tv;
        this.address = address;
        this.channel = channel;
        this.family = family;
        this.listener = listener;
        options = family.options;
        volume = family.volume(address);
        side.execute(() -> {
            volume.opened();
            SamsungInfo now = family.info(address);
            if (now != null) {
                power(now.power());
            }
        });
        readVolumeIn(0);
        channel.whenClosed(() -> {
            side.shutdownNow();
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

    private void power(String power) {
        if (SamsungInfo.OFF.equals(power)) {
            volume.slept();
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

    /** One reading at a time: a burst of keys shares it, and the sooner of two waits counts. */
    private synchronized void readVolumeIn(long ms) {
        if (reading != null && !reading.isDone() && reading.getDelay(TimeUnit.MILLISECONDS) <= ms) {
            return;
        }
        if (reading != null) {
            reading.cancel(false);
        }
        try {
            reading = side.schedule(this::readVolume, ms, TimeUnit.MILLISECONDS);
        } catch (RejectedExecutionException e) {
            // The session ended.
        }
    }

    private void readVolume() {
        synchronized (this) {
            // From here on a key asks for another reading.
            reading = null;
        }
        Integer level = volume.read();
        if (level != null) {
            change(now -> new TvState(now.power(), now.app(), level));
            return;
        }
        Long wait = volume.retryIn();
        if (wait != null) {
            readVolumeIn(wait);
        }
    }

    // --- commands ---------------------------------------------------------------------------------

    @Override
    public void key(String key, Direction direction) throws TvError {
        String name = SamsungKeys.name(key);
        if (name == null) {
            throw new TvError(TvError.UNSUPPORTED);
        }
        channel.key(
            name,
            switch (direction) {
                case SHORT -> "Click";
                case START_LONG -> "Press";
                case END_LONG -> "Release";
            }
        );
        if (SamsungKeys.VOLUME.contains(key)) {
            readVolumeIn(options.volumeSettleMs);
        }
    }

    @Override
    public void text(String text) throws TvError {
        channel.text(text, options.textAnswerMs);
    }

    /**
     * The button is a toggle: it is pressed once, only on a TV that says it is on, and never again to insist. A TV may
     * take some seconds to say that it is off, and another press meanwhile would turn it on again.
     */
    @Override
    public String powerOff() throws TvError {
        SamsungInfo now = family.info(address);
        if (now == null || "unknown".equals(now.power())) {
            throw new TvError(TvError.UNCERTAIN);
        }
        power(now.power());
        if (SamsungInfo.OFF.equals(now.power())) {
            return "already_off";
        }
        Long pressed = family.powerPresses.get(address);
        if (pressed != null && System.nanoTime() - pressed < options.powerRepeatMs * 1_000_000) {
            throw new TvError(TvError.UNCERTAIN);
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

    @Override
    public void close() {
        channel.close();
    }
}
