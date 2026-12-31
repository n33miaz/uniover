package br.uniover.app.tv.androidtv;

import br.uniover.app.tv.adb.AdbTvs;
import br.uniover.app.tv.core.Deadline;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvApp;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvInput;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvQuestion;
import br.uniover.app.tv.core.TvState;
import java.io.EOFException;
import java.io.IOException;
import java.io.OutputStream;
import java.io.PushbackInputStream;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.UnaryOperator;
import javax.net.ssl.SSLSocket;

/** One session on the remote port. A thread reads what the TV pushes and answers its pings. */
final class RemoteLink implements TvLink {

    private static final Set<String> VOLUME_KEYS = Set.of("VOLUME_UP", "VOLUME_DOWN", "MUTE");

    /** How long a TV that does not push its volume takes to settle after a key. */
    private static final long VOLUME_SETTLE_MS = 800;

    private final SSLSocket socket;
    /** Under {@link #socket}: closing it ends a write that the TV does not take, which TLS would wait for. */
    private final Socket plain;
    /** Guarded by {@link #writing}. */
    OutputStream out;
    private final PairedTv tv;
    private final TvLimits limits;
    private final TvMemory memory;
    private final TextEntry entry;
    private final Listener listener;
    private final AdbTvs adb;
    private final CountDownLatch started = new CountDownLatch(1);
    private final Object stateLock = new Object();
    private final ReentrantLock writing = new ReentrantLock();
    /** The listener hears the states in order: each one is read under this lock. */
    private final Object telling = new Object();
    private final AtomicBoolean volumeAsked = new AtomicBoolean();
    private final AtomicInteger volumeKeys = new AtomicInteger();
    /** The TV pushes its volume, so nobody has to ask for it. */
    private volatile boolean volumePushed;
    private volatile boolean open = true;
    private volatile TvError why;
    private volatile int imeCounter;
    private volatile int fieldCounter;
    /** The counters came with the field in focus, which knows better than the last edit. Used only by the reader. */
    private boolean imeCounted;
    private boolean fieldCounted;
    private volatile long sentAt = System.nanoTime();
    private int features = RemoteMessages.FEATURES;
    private TvState state = TvState.UNKNOWN;
    private boolean ended;
    /** When this session pressed the button of a TV that was off. Used by one thread at a time, like the commands. */
    private Long turnedOnAt;

    RemoteLink(
        SSLSocket socket,
        Socket plain,
        PairedTv tv,
        TvLimits limits,
        TvMemory memory,
        Listener listener,
        AdbTvs adb,
        TimeLeft left
    ) throws TvError {
        this.socket = socket;
        this.plain = plain;
        this.tv = tv;
        this.limits = limits;
        this.memory = memory;
        entry = memory.entry;
        entry.reconnected();
        this.listener = listener;
        this.adb = adb;
        try {
            socket.setSoTimeout(limits.silenceMs);
            out = socket.getOutputStream();
        } catch (IOException e) {
            close();
            throw new TvError(TvError.FAILED);
        }
        Thread reader = new Thread(this::read, "tv-read");
        reader.setDaemon(true);
        reader.start();
        try {
            if (started.await(left.atMost(limits.connectMs), TimeUnit.MILLISECONDS) && open) {
                askVolume(limits.volumeWaitMs);
                return;
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        close();
        throw why == null ? new TvError(TvError.UNREACHABLE) : why;
    }

    @Override
    public PairedTv tv() {
        return tv;
    }

    @Override
    public boolean isOpen() {
        return open;
    }

    // --- what the TV says -------------------------------------------------------------------------

    private void read() {
        try {
            PushbackInputStream in = new PushbackInputStream(socket.getInputStream());
            while (open) {
                awaitMessage(in);
                handle(Proto.read(in));
            }
        } catch (IOException e) {
            if (PinnedTls.refusedByPeer(e)) {
                why = new TvError(PinnedTls.CERTIFICATE_REFUSED);
            }
        } catch (TvError e) {
            // The answer did not go out: the session is already ending.
        }
        end();
    }

    /** The TV pings only while no command arrives, so its silence counts from the last message of either side. */
    private void awaitMessage(PushbackInputStream in) throws IOException {
        int first;
        while (true) {
            try {
                first = in.read();
                break;
            } catch (SocketTimeoutException e) {
                long left = limits.silenceMs - TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - sentAt);
                if (left <= 0) {
                    throw e;
                }
                socket.setSoTimeout((int) left);
            }
        }
        if (first < 0) {
            throw new EOFException();
        }
        in.unread(first);
        socket.setSoTimeout(limits.silenceMs);
    }

    private void handle(Proto.Message message) throws TvError {
        Proto.Message part;
        if ((part = message.message(8)) != null) {
            write(RemoteMessages.pong(part.number(1, 0)));
        } else if ((part = message.message(1)) != null) {
            features &= part.number(1, 0);
            write(RemoteMessages.configure(features));
        } else if (message.message(2) != null) {
            write(RemoteMessages.active(features));
        } else if ((part = message.message(40)) != null) {
            String power = part.number(1, 0) != 0 ? "on" : "off";
            change(now -> new TvState(power, now.app(), now.volume()));
            started.countDown();
        } else if ((part = message.message(50)) != null) {
            int max = part.number(6, 0);
            if (max > 0) {
                int percent = Math.max(0, Math.min(100, Math.round(part.number(7, 0) * 100f / max)));
                volumePushed = true;
                change(now -> new TvState(now.power(), now.app(), percent));
            }
        } else if ((part = message.message(20)) != null) {
            Proto.Message about = part.message(1);
            String app = about == null ? "" : cut(about.text(12));
            if (!app.isEmpty() && !app.equals(state.app())) {
                if (state.app() != null) {
                    entry.reset();
                }
                change(now -> new TvState(now.power(), app, now.volume()));
            }
            Proto.Message field = part.message(2);
            imeCounter = about == null ? 0 : about.number(1, 0);
            fieldCounter = field == null ? 0 : field.number(1, 0);
            imeCounted = imeCounter != 0;
            fieldCounted = fieldCounter != 0;
            echo(field);
        } else if ((part = message.message(22)) != null) {
            Proto.Message field = part.message(2);
            if (field != null) {
                fieldCounter = field.number(1, 0);
                fieldCounted = true;
            }
            echo(field);
        } else if ((part = message.message(21)) != null) {
            imeCounter = imeCounted ? imeCounter : part.number(1, 0);
            fieldCounter = fieldCounted ? fieldCounter : part.number(2, 0);
        }
    }

    private String cut(String app) {
        return app.length() <= limits.appMax ? app : app.substring(0, limits.appMax);
    }

    private void echo(Proto.Message field) {
        if (field != null) {
            entry.echo(field.text(2), field.number(1, 0));
        }
    }

    private void change(UnaryOperator<TvState> change) {
        synchronized (stateLock) {
            TvState next = change.apply(state);
            if (next.equals(state)) {
                return;
            }
            state = next;
            stateLock.notifyAll();
        }
        synchronized (telling) {
            TvState now;
            synchronized (stateLock) {
                now = state;
            }
            listener.onState(now);
        }
    }

    /** Some TVs never push their volume: a little after the session opens, and after the volume keys, it is read by ADB. */
    private void askVolume(long waitMs) {
        if (volumePushed || !adb.isAllowed(tv) || !volumeAsked.compareAndSet(false, true)) {
            return;
        }
        Thread reader = new Thread(() -> readVolume(waitMs), "tv-volume");
        reader.setDaemon(true);
        reader.start();
    }

    private void readVolume(long waitMs) {
        int keys = volumeKeys.get();
        try {
            Thread.sleep(waitMs);
            volumeAsked.set(false);
            if (volumeKeys.get() != keys) {
                // More keys came during the wait: the level they leave is read too.
                askVolume(settleMs());
            }
            Integer percent = open && !volumePushed ? adb.volume(tv) : null;
            if (percent != null && open && !volumePushed) {
                change(now -> new TvState(now.power(), now.app(), percent));
            }
        } catch (InterruptedException | TvError e) {
            // The volume stays unknown until the next key.
        }
    }

    private long settleMs() {
        return Math.min(limits.volumeWaitMs, VOLUME_SETTLE_MS);
    }

    // --- what the phone sends ---------------------------------------------------------------------

    /** Before the first byte a closed session is "not sent"; once the write began nobody knows, so it is uncertain. */
    private void write(Proto.Builder message) throws TvError {
        write(message, TimeLeft.NO_LIMIT);
    }

    /** The same, and "expired" when {@code left} ends before the first byte: nothing was sent and the session goes on. */
    private void write(Proto.Builder message, TimeLeft left) throws TvError {
        byte[] bytes = message.framed();
        if (!turnWithin(left)) {
            throw new TvError(TvError.EXPIRED);
        }
        try {
            if (left.ended()) {
                throw new TvError(TvError.EXPIRED);
            }
            if (!open) {
                throw new TvError(TvError.UNREACHABLE);
            }
            try (Deadline whole = left == TimeLeft.NO_LIMIT ? null : new Deadline(plain, left.ms())) {
                out.write(bytes);
                out.flush();
                sentAt = System.nanoTime();
                return;
            } catch (IOException e) {
                open = false;
            }
        } finally {
            writing.unlock();
        }
        end();
        throw new TvError(TvError.UNCERTAIN);
    }

    private boolean turnWithin(TimeLeft left) {
        if (left == TimeLeft.NO_LIMIT) {
            writing.lock();
            return true;
        }
        try {
            return writing.tryLock(left.ms(), TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        }
    }

    @Override
    public void key(String key, Direction direction) throws TvError {
        Integer code = RemoteKeys.code(key);
        if (code == null) {
            throw new TvError(TvError.UNSUPPORTED);
        }
        boolean volume = VOLUME_KEYS.contains(key);
        if (volume && direction != Direction.END_LONG) {
            // A TV that told its volume when the session opened may not tell what the keys do to it.
            volumePushed = false;
        }
        write(RemoteMessages.key(code, direction));
        if (volume) {
            volumeKeys.incrementAndGet();
            askVolume(settleMs());
        }
    }

    /**
     * Characters with a key of their own go as keys, in the same stream as the erasing; any other text goes whole in one
     * message, because the two ways are not ordered between them.
     */
    @Override
    public void text(String text) throws TvError {
        TextEntry.Edit edit = entry.plan(text);
        // What this phone has in the field after each step, for a connection that ends in the middle.
        StringBuilder reached = new StringBuilder(edit.from());
        try {
            for (int left = edit.erase(); left > 0; left--) {
                type(RemoteKeys.DEL);
                reached.setLength(reached.offsetByCodePoints(reached.length(), -1));
            }
            if (edit.insert().codePoints().allMatch(character -> RemoteKeys.typing(character) != null)) {
                for (char character : edit.insert().toCharArray()) {
                    type(RemoteKeys.typing(character));
                    reached.append(character);
                }
            } else {
                refuseChanged();
                write(RemoteMessages.text(edit.insert(), imeCounter, fieldCounter));
            }
            entry.done();
        } catch (TvError e) {
            entry.stoppedAt(reached.toString());
            throw e;
        }
    }

    private void type(int code) throws TvError {
        refuseChanged();
        write(RemoteMessages.key(code, Direction.SHORT));
    }

    private void refuseChanged() throws TvError {
        if (entry.interrupted()) {
            throw new TvError(TvError.TEXT_CHANGED);
        }
    }

    @Override
    public void launch(String link) throws TvError {
        write(RemoteMessages.link(link));
    }

    // --- what only the debugging port offers --------------------------------------------------------

    @Override
    public boolean listsAppsAside() {
        return true;
    }

    @Override
    public List<TvApp> apps() throws TvError {
        return adb.apps(tv);
    }

    @Override
    public void launchApp(String app) throws TvError {
        adb.launch(tv, app);
    }

    @Override
    public void openSettings(String screen) throws TvError {
        adb.openSettings(tv, screen);
    }

    @Override
    public TvInput.Listed inputs() throws TvError {
        return adb.inputs(tv);
    }

    @Override
    public void selectInput(String input) throws TvError {
        adb.selectInput(tv, input);
    }

    @Override
    public void askAdb(TvQuestion question) throws TvError {
        adb.ask(tv, question, this::isOpen);
        askVolume(limits.volumeWaitMs);
    }

    /**
     * The same toggle: a TV that is still going off, or that was just told to turn on, is not pressed again. A button that did
     * not leave in time is uncertain too, because the request already sent a wake packet.
     */
    @Override
    public void powerOn(TimeLeft left) throws TvError {
        synchronized (stateLock) {
            if (!"off".equals(state.power())) {
                return;
            }
        }
        if (!memory.justPoweredOff() && !left.ended()) {
            try {
                pressPower(left);
            } catch (TvError e) {
                throw TvError.EXPIRED.equals(e.code) ? new TvError(TvError.UNCERTAIN) : e;
            }
            turnedOnAt = System.nanoTime();
        }
    }

    private boolean justTurnedOn() {
        return turnedOnAt != null && System.nanoTime() - turnedOnAt < TimeUnit.MILLISECONDS.toNanos(TvMemory.POWER_REPEAT_MS);
    }

    private void pressPower(TimeLeft left) throws TvError {
        try {
            write(RemoteMessages.key(RemoteKeys.POWER, Direction.SHORT), left);
            memory.poweredOff();
        } catch (TvError e) {
            if (TvError.UNCERTAIN.equals(e.code)) {
                memory.poweredOff();
            }
            throw e;
        }
    }

    /**
     * The button is a toggle: it is pressed once, only with the TV on, and never again to insist. That holds for a new
     * request right after a press too, even on another connection: a TV that is going off may still say that it is on.
     */
    @Override
    public String powerOff() throws TvError {
        synchronized (stateLock) {
            if ("off".equals(state.power())) {
                return "already_off";
            }
        }
        // After its own press here, a TV that says it is on has finished turning on.
        if (memory.justPoweredOff() && !justTurnedOn()) {
            return "sent";
        }
        turnedOnAt = null;
        pressPower(TimeLeft.NO_LIMIT);
        long until = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(limits.powerOffConfirmMs);
        synchronized (stateLock) {
            while (open && !"off".equals(state.power())) {
                long left = TimeUnit.NANOSECONDS.toMillis(until - System.nanoTime());
                if (left <= 0) {
                    break;
                }
                try {
                    stateLock.wait(left);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
            return "off".equals(state.power()) ? "off" : "sent";
        }
    }

    // --- the end ----------------------------------------------------------------------------------

    private void end() {
        boolean first = !finished();
        close();
        if (first && started.getCount() == 0) {
            // Whatever ended a session that worked, only opening the next one tells if the pairing still holds.
            listener.onClosed(null);
        }
        started.countDown();
    }

    private synchronized boolean finished() {
        boolean before = ended;
        ended = true;
        return before;
    }

    @Override
    public void close() {
        open = false;
        Dialer.closeQuietly(socket);
        synchronized (stateLock) {
            stateLock.notifyAll();
        }
    }
}
