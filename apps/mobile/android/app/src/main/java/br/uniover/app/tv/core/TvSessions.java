package br.uniover.app.tv.core;

import java.net.DatagramSocket;
import java.net.InetAddress;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.LongSupplier;
import java.util.stream.Collectors;

/**
 * The searches, the pairing and the open connections of the app. Each TV has one thread, so its commands arrive in order.
 * Every answer is a future that ends with a value or with a {@link TvError}.
 */
public final class TvSessions implements AutoCloseable {

    public interface Events {
        void state(String id, TvStatus status);

        /** {@code phase}: {@code done} (with the TV) or {@code failed} (with the error code). */
        void pairing(String foundId, String phase, PairedTv tv, String error);

        /** A TV of the search still running, once it is known which one it is; again when its name comes later. */
        default void found(FoundTv tv) {}
    }

    /** A paired TV and its state now. */
    public record Listed(PairedTv tv, TvStatus status) {}

    private interface Work<T> {
        T run() throws TvError;
    }

    /** Work with a TV by a connection of its own. */
    interface OnTv<T> {
        T run(PairedTv tv) throws TvError;
    }

    private interface OnLink<T> {
        T run(TvLink link) throws TvError;
    }

    record Seen(String family, InetAddress address, String name, long at) {}

    private static final int NAME_MAX = 60;
    private static final long TURN_POLL_MS = 10;

    private final TvFamilies families;
    private final PairedTvs tvs;
    private final NetworkAccess network;
    private final AddressRules.Check rule;
    final TvLimits limits;
    private final LongSupplier clock;
    final Events events;
    private final ThreadFactory threads = work -> {
        Thread thread = new Thread(work, "tv");
        thread.setDaemon(true);
        return thread;
    };
    final ExecutorService pool = Executors.newCachedThreadPool(threads);
    final ScheduledThreadPoolExecutor timer = new ScheduledThreadPoolExecutor(1, threads);
    private final AtomicBoolean idleCheck = new AtomicBoolean();
    WakePacket.Sockets wakeSockets = DatagramSocket::new;
    private final Map<String, Lane> lanes = new ConcurrentHashMap<>();
    private final Map<String, Seen> seen = new HashMap<>();
    private final SlidingLimit pairStarts;

    private Search search;
    private Long searchEndedAt;
    private PairingAttempt pairing;
    private Future<?> hiding;
    private volatile boolean visible = true;
    /** The TV the remote was using when the app was hidden, or {@code null}. */
    private String front;

    public TvSessions(
        TvFamilies families,
        PairedTvs tvs,
        NetworkAccess network,
        AddressRules.Check rule,
        TvLimits limits,
        LongSupplier clock,
        Events events
    ) {
        this.families = families;
        this.tvs = tvs;
        this.network = network;
        this.rule = rule;
        this.limits = limits;
        this.clock = clock;
        this.events = events;
        pairStarts = new SlidingLimit(limits.pairStarts, limits.pairWindowMs, clock);
    }

    // --- what there is --------------------------------------------------------------------------

    public List<TvFamily> families() {
        return families.offered();
    }

    public List<Listed> list() throws TvError {
        List<Listed> list = new ArrayList<>();
        for (PairedTv tv : tvs.all()) {
            Lane lane = lanes.get(tv.id());
            TvStatus idle = new TvStatus(false, false, TvState.UNKNOWN, adb(tv));
            list.add(new Listed(tv, lane == null ? idle : lane.status()));
        }
        return list;
    }

    private String adb(PairedTv tv) {
        try {
            return tv == null ? null : families.get(tv.family()).adb(tv);
        } catch (TvError e) {
            return null;
        }
    }

    /** Which TV this is for an account: the same in all its phones. Nothing is asked to the TV. */
    public CompletableFuture<String> accountHash(String id, String account) {
        Task<String> task = new Task<>(() -> {
            PairedTv tv = id == null ? null : tvs.get(id);
            if (tv == null) {
                throw new TvError(TvError.UNKNOWN_TV);
            }
            String identity = families.get(tv.family()).identity(tv);
            if (identity == null) {
                throw new TvError(TvError.NO_IDENTITY);
            }
            return TvIdentity.hash(account, tv.family(), identity);
        });
        pool.execute(task);
        return task.answer;
    }

    boolean connecting(String id) {
        Lane lane = lanes.get(id);
        return lane != null && lane.connecting;
    }

    // --- search ---------------------------------------------------------------------------------

    /** {@code family}: one of them or {@code null} for all the offered ones. */
    public synchronized CompletableFuture<List<FoundTv>> discover(String family) {
        try {
            List<TvFamily> asked = family == null ? families.offered() : List.of(families.get(family));
            if (search != null) {
                throw new TvError(TvError.BUSY);
            }
            if (searchEndedAt != null && clock.getAsLong() - searchEndedAt < limits.searchGapMs) {
                throw new TvError(TvError.RATE_LIMITED);
            }
            if (network.current() == null) {
                throw new TvError(TvError.NO_NETWORK);
            }
            Search next = new Search(asked.size());
            search = next;
            timer.schedule(() -> next.end(null), limits.searchMs, TimeUnit.MILLISECONDS);
            for (TvFamily one : asked) {
                pool.execute(() -> next.run(one));
            }
            return next.answer;
        } catch (TvError e) {
            return CompletableFuture.failedFuture(e);
        }
    }

    private final class Search {

        final CompletableFuture<List<FoundTv>> answer = new CompletableFuture<>();
        private final Map<InetAddress, Seen> found = new LinkedHashMap<>();
        /** The id of the TV at each address: the one of the paired TV that proved itself, or a new one. */
        private final Map<InetAddress, String> ids = new HashMap<>();
        /** The address each id stands for: a TV may have two, as one on the cable and on the Wi-Fi. */
        private final Map<String, InetAddress> owners = new HashMap<>();
        /** The families still searching and the TVs still asked who they are. */
        private int running;
        private volatile boolean stopped;

        Search(int families) {
            running = families;
        }

        void run(TvFamily family) {
            try {
                family.discover(
                    new TvSearch() {
                        @Override
                        public boolean stopped() {
                            return stopped;
                        }

                        @Override
                        public void found(String name, InetAddress address) {
                            add(family, name, address);
                        }
                    }
                );
            } catch (TvError | RuntimeException e) {
                // A family that cannot search does not hide what the others found.
            }
            done();
        }

        private void done() {
            synchronized (this) {
                running--;
                if (running > 0) {
                    return;
                }
            }
            end(null);
        }

        private void add(TvFamily family, String name, InetAddress address) {
            synchronized (TvSessions.this) {
                synchronized (this) {
                    if (stopped || !rule.allows(address)) {
                        return;
                    }
                    Seen before = found.get(address);
                    Seen now = new Seen(family.id(), address, cleanName(name), clock.getAsLong());
                    if (before == null) {
                        found.put(address, now);
                        running++;
                        pool.execute(() -> recognize(family, address));
                    } else if (before.name() == null && before.family().equals(family.id())) {
                        found.put(address, now);
                        if (now.name() != null && ids.containsKey(address)) {
                            tell(now);
                        }
                    }
                }
            }
        }

        /** The page may pair with this TV from now on. Runs with both locks, so nothing is told after the end. */
        private void tell(Seen tv) {
            FoundTv told = list(tv);
            if (told != null) {
                events.found(told);
            }
        }

        /** The TV as the page sees it, or {@code null} when it is already there by another address. */
        private FoundTv list(Seen tv) {
            String id = ids.computeIfAbsent(tv.address(), address -> UUID.randomUUID().toString());
            InetAddress owner = owners.putIfAbsent(id, tv.address());
            if (owner != null && !owner.equals(tv.address())) {
                return null;
            }
            seen.put(id, tv);
            return new FoundTv(id, tv.family(), tv.name());
        }

        /** Beside the search, which still ends at its limit: a TV that did not prove itself by then is a new one. */
        private void recognize(TvFamily family, InetAddress address) {
            String id = null;
            try {
                id = pairedAt(family, address);
            } catch (TvError | RuntimeException e) {
                // Nobody can tell which one it is: it stays in the list as a new one.
            }
            synchronized (TvSessions.this) {
                synchronized (this) {
                    if (!stopped) {
                        if (id != null) {
                            ids.put(address, id);
                        }
                        tell(found.get(address));
                    }
                }
            }
            done();
        }

        private String pairedAt(TvFamily family, InetAddress address) throws TvError {
            List<PairedTv> candidates = new ArrayList<>();
            for (PairedTv tv : tvs.all()) {
                if (tv.family().equals(family.id()) && family.identity(tv) != null) {
                    // The address proves nothing, it only says which one to ask about first.
                    candidates.add(address.getHostAddress().equals(tv.address()) ? 0 : candidates.size(), tv);
                }
            }
            for (PairedTv tv : candidates) {
                if (stopped) {
                    return null;
                }
                if (family.proves(tv, address)) {
                    return tv.id();
                }
            }
            return null;
        }

        void end(TvError why) {
            synchronized (TvSessions.this) {
                synchronized (this) {
                    if (stopped) {
                        return;
                    }
                    stopped = true;
                }
                search = null;
                searchEndedAt = clock.getAsLong();
                if (why == null) {
                    forgetOld();
                    List<FoundTv> list = found
                        .values()
                        .stream()
                        .map(this::list)
                        .filter(Objects::nonNull)
                        .collect(Collectors.toList());
                    pool.execute(() -> answer.complete(list));
                    return;
                }
            }
            answer.completeExceptionally(why);
        }
    }

    /** The search of a family, for one paired TV. It ends at the first address where the TV proves who it is. */
    private final class Finding implements TvSearch, Runnable {

        /** {@code null} when the TV has no other address, or the search ended without it. */
        final CompletableFuture<InetAddress> address = new CompletableFuture<>();
        private final TvFamily family;
        private final PairedTv tv;
        private final Set<InetAddress> asked = ConcurrentHashMap.newKeySet();

        Finding(TvFamily family, PairedTv tv) {
            this.family = family;
            this.tv = tv;
        }

        @Override
        public void run() {
            try {
                family.discover(this);
            } catch (TvError | RuntimeException e) {
                // A search that fails finds nothing.
            }
            address.complete(null);
        }

        @Override
        public boolean stopped() {
            return address.isDone();
        }

        @Override
        public void found(String name, InetAddress candidate) {
            if (stopped() || !rule.allows(candidate) || !asked.add(candidate) || !family.proves(tv, candidate)) {
                return;
            }
            // Back where it was: opening it again now could make it ask again.
            address.complete(candidate.getHostAddress().equals(tv.address()) ? null : candidate);
        }
    }

    public static String cleanName(String name) {
        if (name == null) {
            return null;
        }
        String clean = name.replaceAll("\\p{Cntrl}", " ").trim();
        int length = Math.min(NAME_MAX, clean.codePointCount(0, clean.length()));
        return length == 0 ? null : clean.substring(0, clean.offsetByCodePoints(0, length));
    }

    private void forgetOld() {
        seen.values().removeIf(tv -> clock.getAsLong() - tv.at() > limits.foundTtlMs);
    }

    // --- pairing --------------------------------------------------------------------------------

    /**
     * Makes the TV with this search id show its code or question. A pairing already open is given up, and a search still
     * running ends with what it found: the person chose.
     */
    public synchronized CompletableFuture<TvPairing.Method> pairStart(String foundId) {
        try {
            forgetOld();
            Seen tv = seen.get(foundId);
            if (tv == null) {
                throw new TvError(TvError.NOT_FOUND);
            }
            TvFamily family = families.get(tv.family());
            if (!pairStarts.tryUse()) {
                throw new TvError(TvError.RATE_LIMITED);
            }
            if (search != null) {
                search.end(null);
            }
            endPairing(TvError.CANCELLED);
            PairingAttempt next = new PairingAttempt(this, foundId, tv, family);
            pairing = next;
            pool.execute(next::start);
            return next.started;
        } catch (TvError e) {
            return CompletableFuture.failedFuture(e);
        }
    }

    /** Ends the open pairing with the code of the screen. One try: a refused code needs a new one. */
    public CompletableFuture<PairedTv> pairFinish(String foundId, String code) {
        return pairFinish(foundId, code, false);
    }

    /**
     * With {@code retry}, a code that {@link TvPairing#matches} refuses leaves the pairing open, up to
     * {@link TvLimits#pairTries}. A code that was sent to the TV always ends it.
     */
    public CompletableFuture<PairedTv> pairFinish(String foundId, String code, boolean retry) {
        PairingAttempt open;
        synchronized (this) {
            open = pairing;
            if (open == null || !open.foundId.equals(foundId) || !open.waitsCode()) {
                return CompletableFuture.failedFuture(new TvError(TvError.PAIR_CLOSED));
            }
            if (retry && open.triesAgain(code)) {
                return CompletableFuture.failedFuture(new TvError(TvError.CODE_MISMATCH));
            }
            pairing = null;
        }
        CompletableFuture<PairedTv> answer = new CompletableFuture<>();
        pool.execute(() -> open.finish(code, answer));
        return answer;
    }

    public synchronized void pairCancel(String foundId) {
        if (pairing != null && pairing.foundId.equals(foundId)) {
            endPairing(TvError.CANCELLED);
        }
    }

    private synchronized void endPairing(String why) {
        PairingAttempt open = pairing;
        pairing = null;
        if (open != null) {
            open.giveUp(why);
        }
    }

    /** The person took too long. An attempt that is not the open one any more stays as it is. */
    synchronized void expire(PairingAttempt attempt) {
        if (pairing == attempt) {
            endPairing(TvError.PAIR_CLOSED);
        }
    }

    synchronized void drop(PairingAttempt attempt) {
        if (pairing == attempt) {
            pairing = null;
        }
    }

    /**
     * Opens the first session, right after the TV accepted this phone, for what only a session teaches: the certificate,
     * when the pairing of the family does not prove it. The same certificate as a TV already in the list is that TV.
     */
    PairedTv remember(TvFamily family, PairedTv accepted) throws TvError {
        PairedTv learned = accepted.withId(UUID.randomUUID().toString());
        try (TvLink first = family.open(learned, new Quiet())) {
            learned = first.tv();
        } catch (TvError e) {
            // The TV is still settling: the next session teaches it.
        }
        String certificate = learned.data().get(PairedTv.CERTIFICATE);
        for (PairedTv known : tvs.all()) {
            if (
                certificate != null &&
                known.family().equals(learned.family()) &&
                certificate.equals(known.data().get(PairedTv.CERTIFICATE))
            ) {
                learned = learned.withId(known.id());
            }
        }
        Lane old = lanes.remove(learned.id());
        if (old != null) {
            old.end();
        }
        tvs.put(learned);
        return learned;
    }

    private static final class Quiet implements TvLink.Listener {

        @Override
        public void onState(TvState state) {}

        @Override
        public void onClosed(TvError why) {}
    }

    /** The page is gone: nobody waits for a search or a pairing any more, and no TV is in use. */
    public void cancelPending() {
        synchronized (this) {
            front = null;
        }
        endPending();
    }

    private void endPending() {
        Search running;
        synchronized (this) {
            running = search;
            endPairing(TvError.CANCELLED);
        }
        for (Lane lane : lanes.values()) {
            lane.endQuestion();
            lane.endWait();
        }
        if (running != null) {
            running.end(new TvError(TvError.CANCELLED));
        }
    }

    // --- commands -------------------------------------------------------------------------------

    /**
     * Opens the session. With {@code power} the person asked to turn the TV on: a TV off the network gets the wake packet and
     * some time to start, and one that is on the network and off gets its button pressed.
     */
    public CompletableFuture<TvStatus> wake(String id, boolean power) {
        Lane known = id == null ? null : lanes.get(id);
        boolean reopening = known != null && known.reopening;
        return submit(id, power, lane -> {
            if (!power) {
                lane.ensureOpen(reopening ? lane.notReopened : null);
                return lane.status();
            }
            if (!lane.isOpen() && sendWakePacket(id)) {
                lane.awaitStart();
            }
            lane.turnOn();
            return lane.status();
        });
    }

    private boolean sendWakePacket(String id) throws TvError {
        LocalNetwork now = network.current();
        PairedTv tv = tvs.get(id);
        return (
            now != null &&
            tv != null &&
            WakePacket.sendWide(tv.mac(), now.broadcast(), limits.wakePorts, network::bind, wakeSockets)
        );
    }

    public CompletableFuture<Void> key(String id, String key, TvLink.Direction direction, long maxAgeMs) {
        long asked = clock.getAsLong();
        long limit = Math.min(maxAgeMs, limits.keyMaxAgeMs);
        return submit(id, lane -> {
            lane.waitTurn(asked, limit, direction);
            return lane.on(link -> {
                refuseLate(asked, limit, direction);
                link.key(key, direction);
                return null;
            });
        });
    }

    /** The release of a held button is always worth sending. */
    private void refuseLate(long asked, long limit, TvLink.Direction direction) throws TvError {
        if (direction != TvLink.Direction.END_LONG && clock.getAsLong() - asked > limit) {
            throw new TvError(TvError.EXPIRED);
        }
    }

    public CompletableFuture<Void> text(String id, String text) {
        return command(id, link -> {
            link.text(text);
            return null;
        });
    }

    public CompletableFuture<Void> launch(String id, String url) {
        return command(id, link -> {
            link.launch(url);
            return null;
        });
    }

    /** Only an app of the TV's own list. */
    public CompletableFuture<Void> launchApp(String id, String app) {
        return submit(id, lane -> lane.on(link -> {
            if (!lane.family.isApp(app)) {
                throw new TvError(TvError.INVALID);
            }
            if (!lane.apps.contains(app)) {
                lane.readApps(link);
            }
            if (!lane.apps.contains(app)) {
                throw new TvError(TvError.INVALID);
            }
            link.launchApp(app);
            return null;
        }));
    }

    public CompletableFuture<List<TvApp>> apps(String id) {
        return submit(id, lane -> {
            TvLink link = lane.ensureOpen();
            if (!link.listsAppsAside()) {
                return CompletableFuture.completedFuture(lane.on(lane::readApps));
            }
            Task<List<TvApp>> aside = new Task<>(() -> lane.readApps(link));
            pool.execute(aside);
            return aside.answer;
        }).thenCompose(list -> list);
    }

    /**
     * Asks the TV to accept this phone by its debugging port. Only the person starts it, with the page open: hiding the app,
     * leaving the page or {@link #cancelAdb} ends it.
     */
    public CompletableFuture<Void> allowAdb(String id) {
        Lane lane;
        TvQuestion question;
        try {
            lane = lane(id);
            question = lane.newQuestion();
        } catch (TvError e) {
            return CompletableFuture.failedFuture(e);
        }
        return submit(id, same -> {
            TvLink link = lane.ensureOpen();
            // The person may take a minute: the keys do not wait for it.
            Task<Void> aside = new Task<>(() -> {
                link.askAdb(question);
                return null;
            });
            pool.execute(aside);
            return aside.answer;
        })
            .thenCompose(asked -> asked)
            .whenComplete((done, error) -> lane.closeQuestion(question));
    }

    public void cancelAdb(String id) {
        Lane lane = id == null ? null : lanes.get(id);
        if (lane != null) {
            lane.endQuestion();
        }
    }

    /** Runs beside the commands. The state goes out at the end, because the TV may have refused this phone. */
    <T> CompletableFuture<T> aside(String id, OnTv<T> work) {
        try {
            if (!visible) {
                throw new TvError(TvError.HIDDEN);
            }
            Lane lane = lane(id);
            PairedTv tv = tvs.get(id);
            Task<T> task = new Task<>(() -> {
                try {
                    return work.run(tv);
                } finally {
                    lane.publish();
                }
            });
            pool.execute(task);
            return task.answer;
        } catch (TvError e) {
            return CompletableFuture.failedFuture(e);
        }
    }

    public CompletableFuture<Void> openSettings(String id, String screen) {
        return command(id, link -> {
            link.openSettings(screen);
            return null;
        });
    }

    public CompletableFuture<TvInput.Listed> inputs(String id) {
        return onInputs(id, TvLink::inputs);
    }

    public CompletableFuture<Void> selectInput(String id, String input) {
        return onInputs(id, link -> {
            link.selectInput(input);
            return null;
        });
    }

    private <T> CompletableFuture<T> onInputs(String id, OnLink<T> work) {
        return submit(id, lane -> {
            TvLink link = lane.ensureOpen();
            if (!link.listsInputsAside()) {
                return CompletableFuture.completedFuture(lane.on(work));
            }
            Task<T> aside = new Task<>(() -> lane.checked(work, link));
            pool.execute(aside);
            return aside.answer;
        }).thenCompose(answer -> answer);
    }

    public CompletableFuture<String> powerOff(String id) {
        return command(id, TvLink::powerOff);
    }

    public CompletableFuture<Void> forget(String id) {
        if (id == null) {
            return CompletableFuture.failedFuture(new TvError(TvError.UNKNOWN_TV));
        }
        CompletableFuture<Void> answer = new CompletableFuture<>();
        pool.execute(() -> {
            try {
                PairedTv tv = tvs.get(id);
                tvs.remove(id);
                Lane lane = lanes.remove(id);
                if (lane != null) {
                    lane.end();
                }
                if (tv != null) {
                    families.get(tv.family()).forget(tv);
                }
                answer.complete(null);
            } catch (TvError | RuntimeException e) {
                answer.completeExceptionally(asTvError(e));
            }
        });
        return answer;
    }

    private <T> CompletableFuture<T> command(String id, OnLink<T> work) {
        return submit(id, lane -> lane.on(work));
    }

    private interface OnLane<T> {
        T run(Lane lane) throws TvError;
    }

    private <T> CompletableFuture<T> submit(String id, OnLane<T> work) {
        return submit(id, true, work);
    }

    /** {@code asked}: a command of the person, for which whoever waits for the same TV gives way. */
    private <T> CompletableFuture<T> submit(String id, boolean asked, OnLane<T> work) {
        try {
            if (!visible) {
                throw new TvError(TvError.HIDDEN);
            }
            Lane lane = lane(id);
            int turn = asked ? lane.endWait() : lane.turn.get();
            Task<T> task = new Task<>(() -> {
                lane.mine = turn;
                return work.run(lane);
            });
            lane.execute(task);
            return task.answer;
        } catch (TvError e) {
            return CompletableFuture.failedFuture(e);
        }
    }

    private synchronized Lane lane(String id) throws TvError {
        PairedTv tv = tvs.get(id);
        if (tv == null) {
            throw new TvError(TvError.UNKNOWN_TV);
        }
        Lane lane = lanes.get(id);
        if (lane == null) {
            lane = new Lane(id, families.get(tv.family()));
            lanes.put(id, lane);
        }
        return lane;
    }

    private static final class Task<T> implements Runnable {

        final CompletableFuture<T> answer = new CompletableFuture<>();
        private final Work<T> work;

        Task(Work<T> work) {
            this.work = work;
        }

        @Override
        public void run() {
            try {
                answer.complete(work.run());
            } catch (TvError | RuntimeException e) {
                answer.completeExceptionally(asTvError(e));
            }
        }

        void drop() {
            answer.completeExceptionally(new TvError(TvError.EXPIRED));
        }
    }

    static TvError asTvError(Throwable error) {
        if (error instanceof CompletionException && error.getCause() != null) {
            return asTvError(error.getCause());
        }
        return error instanceof TvError ? (TvError) error : new TvError(TvError.FAILED);
    }

    // --- the life of the connections --------------------------------------------------------------

    /**
     * Hidden, the app sends nothing: what waited is dropped at once and the connections close a little later. Back on the
     * screen, the TV that was in use opens at once, while the page still wakes up to ask for it.
     */
    public synchronized void setVisible(boolean now) {
        if (visible && !now) {
            front = inUse();
        }
        visible = now;
        if (hiding != null) {
            hiding.cancel(false);
            hiding = null;
        }
        if (now) {
            reopen(front);
            front = null;
            return;
        }
        for (Lane lane : lanes.values()) {
            lane.empty();
            lane.endQuestion();
            lane.endWait();
            lane.stopLooking();
        }
        hiding = timer.schedule(
            () -> {
                endPending();
                closeLinks(lanes.values());
            },
            limits.hiddenCloseMs,
            TimeUnit.MILLISECONDS
        );
    }

    /** The open TV used last, if the remote was on the screen until now. */
    private String inUse() {
        Lane last = null;
        for (Lane lane : lanes.values()) {
            if (lane.isOpen() && (last == null || lane.usedAt > last.usedAt)) {
                last = lane;
            }
        }
        return last == null || clock.getAsLong() - last.usedAt > limits.frontUsedMs ? null : last.id;
    }

    /** One try, at the address the TV had: looking for it elsewhere is left for the page to ask. */
    private void reopen(String id) {
        Lane lane = id == null ? null : lanes.get(id);
        if (lane == null || lane.isOpen()) {
            return;
        }
        lane.reopening = true;
        submit(id, false, same -> {
            same.reopen();
            return null;
        }).whenComplete((done, error) -> lane.reopening = false);
    }

    /** Another network, or a VPN: an address means nothing there until the TV proves again who it is. */
    public void networkChanged() {
        cancelPending();
        synchronized (this) {
            seen.clear();
        }
        // Let go of now, so that a command given from here on opens its own; closing writes to the TV, on another thread.
        List<Runnable> closings = new ArrayList<>();
        for (Lane lane : lanes.values()) {
            lane.empty();
            closings.add(lane.letGo());
            lane.forgetNetwork();
        }
        pool.execute(() -> closings.forEach(Runnable::run));
    }

    /** Runs only while there is a connection to close: nothing wakes the phone up for nothing. */
    private void checkIdleLater() {
        if (!idleCheck.compareAndSet(false, true)) {
            return;
        }
        try {
            timer.schedule(this::closeIdle, limits.idleCheckMs, TimeUnit.MILLISECONDS);
        } catch (RejectedExecutionException e) {
            // The app is closing, and the connections with it.
        }
    }

    private void closeIdle() {
        idleCheck.set(false);
        long now = clock.getAsLong();
        boolean open = false;
        for (Lane lane : lanes.values()) {
            if (now - lane.usedAt > limits.idleCloseMs) {
                lane.closeLink();
            }
            open |= lane.isOpen();
        }
        if (open) {
            checkIdleLater();
        }
    }

    private static void closeLinks(Collection<Lane> lanes) {
        for (Lane lane : lanes) {
            lane.empty();
            lane.closeLink();
        }
    }

    @Override
    public void close() {
        cancelPending();
        for (Lane lane : lanes.values()) {
            lane.empty();
            lane.executor.shutdownNow();
        }
        timer.shutdownNow();
        if (!pool.isShutdown()) {
            // Closing writes to the TV, and this runs on the thread of the page.
            pool.execute(() -> closeLinks(lanes.values()));
        }
        pool.shutdown();
    }

    /** One TV: its thread, its short queue and its connection. */
    final class Lane {

        private final String id;
        private final TvFamily family;
        private final SlidingLimit keys = new SlidingLimit(limits.keysPerSecond, 1000, clock);
        final ThreadPoolExecutor executor = new ThreadPoolExecutor(
            1,
            1,
            limits.laneIdleMs,
            TimeUnit.MILLISECONDS,
            new ArrayBlockingQueue<>(limits.queue),
            threads
        );
        /** The ids of the last app list the TV gave. */
        volatile Set<String> apps = Set.of();
        volatile boolean connecting;
        /** The app came back and opens this TV by itself. A wake asked meanwhile takes its result. */
        volatile boolean reopening;
        /** Why that did not work, or {@code null}. Only the thread of this TV uses it. */
        private TvError notReopened;
        volatile long usedAt = clock.getAsLong();
        /** Goes up when the connections must end, so one that was still opening is not kept. */
        private int round;
        private boolean ended;
        private LinkWatcher watcher;
        private boolean needsPairing;
        private TvStatus published;
        /** What the person asked the TV to accept and was not answered yet. */
        private TvQuestion question;
        private final SlidingLimit states = new SlidingLimit(limits.statesPerSecond, 1000, clock);
        /** A state above the limit waits for its turn: {@link #publishLater} sends the newest one. */
        private boolean late;
        /** Goes up when who waits for this TV must give up: another command, or the person left. */
        private final AtomicInteger turn = new AtomicInteger();
        /** The {@link #turn} of the work that runs now. Only the thread of this TV uses it. */
        private int mine;
        /** When this TV was last searched for at another address. */
        private volatile Long soughtAt;
        private final TvPower power = new TvPower(limits);
        /** Somebody asks about the power, or will soon. */
        private boolean looking;
        /** Goes up when the next question is decided again, so the one decided before asks nothing and decides nothing. */
        private int lookRound;

        Lane(String id, TvFamily family) {
            this.id = id;
            this.family = family;
            executor.allowCoreThreadTimeOut(true);
        }

        List<TvApp> readApps(TvLink link) throws TvError {
            try {
                List<TvApp> list = link.apps();
                apps = list.stream().map(TvApp::id).collect(Collectors.toSet());
                return list;
            } finally {
                // The TV may have refused this phone now.
                publish();
            }
        }

        synchronized TvQuestion newQuestion() throws TvError {
            if (!visible) {
                throw new TvError(TvError.HIDDEN);
            }
            if (question != null) {
                throw new TvError(TvError.BUSY);
            }
            question = new TvQuestion(this::publish);
            return question;
        }

        void closeQuestion(TvQuestion ended) {
            synchronized (this) {
                if (question == ended) {
                    question = null;
                }
            }
            publish();
        }

        void endQuestion() {
            TvQuestion open;
            synchronized (this) {
                open = question;
                question = null;
            }
            if (open != null) {
                open.cancel();
                publish();
            }
        }

        void execute(Task<?> task) throws TvError {
            try {
                executor.execute(task);
            } catch (RejectedExecutionException e) {
                throw new TvError(TvError.BUSY);
            }
        }

        void empty() {
            List<Runnable> waiting = new ArrayList<>();
            executor.getQueue().drainTo(waiting);
            for (Runnable task : waiting) {
                ((Task<?>) task).drop();
            }
        }

        void waitTurn(long asked, long limit, TvLink.Direction direction) throws TvError {
            while (!keys.tryUse()) {
                refuseLate(asked, limit, direction);
                try {
                    Thread.sleep(TURN_POLL_MS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new TvError(TvError.EXPIRED);
                }
            }
            refuseLate(asked, limit, direction);
        }

        /** Ends the wait of a wake given before this one, and the search for the TV at another address. */
        int endWait() {
            return turn.incrementAndGet();
        }

        /**
         * Opens the session of a TV that got the wake packet. Only a TV that is not there yet is tried again, and gets the
         * packet again: one may be lost, and some TVs obey it only some time after they were turned off. One that takes
         * long is also looked for at another address, once: not at the first failure, when it may only be starting, and
         * still with time for another try after it.
         */
        void awaitStart() throws TvError {
            long sentAt = clock.getAsLong();
            long until = sentAt + limits.wakeWaitMs;
            long seekAt = until - limits.searchMs - limits.wakeRetryMs - limits.connectMs;
            boolean sought = false;
            while (true) {
                try {
                    open();
                    return;
                } catch (TvError e) {
                    if (!TvError.UNREACHABLE.equals(e.code)) {
                        throw e;
                    }
                    if (!sought && clock.getAsLong() >= seekAt) {
                        sought = true;
                        if (findAgain(e)) {
                            continue;
                        }
                    }
                    long now = clock.getAsLong();
                    if (now < until && now - sentAt >= limits.wakeRetryMs && awaited()) {
                        // One that fails does not end the wait: the next one may leave.
                        sendWakePacket(id);
                        sentAt = now;
                    }
                    if (now >= until || !rest()) {
                        throw e;
                    }
                }
            }
        }

        private boolean awaited() {
            return visible && turn.get() == mine;
        }

        /** {@code false} when nobody waits any more. */
        private boolean rest() {
            long until = clock.getAsLong() + limits.wakeRetryMs;
            while (awaited()) {
                if (clock.getAsLong() >= until) {
                    return true;
                }
                try {
                    Thread.sleep(TURN_POLL_MS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    return false;
                }
            }
            return false;
        }

        /** A family without this button only opens. */
        void turnOn() throws TvError {
            try {
                on(link -> {
                    link.powerOn();
                    return null;
                });
            } catch (TvError e) {
                if (!TvError.UNSUPPORTED.equals(e.code)) {
                    throw e;
                }
            }
        }

        /** Runs on an open connection. A connection found closed before the first byte is opened again, once. */
        <T> T on(OnLink<T> work) throws TvError {
            TvLink link = ensureOpen();
            try {
                return checked(work, link);
            } catch (TvError e) {
                if (!TvError.UNREACHABLE.equals(e.code)) {
                    throw e;
                }
                forgetLink(link);
            }
            return checked(work, ensureOpen());
        }

        private <T> T checked(OnLink<T> work, TvLink link) throws TvError {
            if (!visible) {
                throw new TvError(TvError.HIDDEN);
            }
            try {
                return work.run(link);
            } finally {
                publish();
            }
        }

        void reopen() throws TvError {
            notReopened = null;
            try {
                open();
            } catch (TvError e) {
                notReopened = e;
                throw e;
            }
        }

        TvLink ensureOpen() throws TvError {
            return ensureOpen(null);
        }

        /**
         * A TV that does not answer may have got another address: it is looked for, and opened there. {@code failed}: how an
         * opening that just ended failed, so that the same one is not made twice.
         */
        TvLink ensureOpen(TvError failed) throws TvError {
            try {
                if (failed != null && !isOpen()) {
                    throw failed;
                }
                return open();
            } catch (TvError e) {
                if (!findAgain(e)) {
                    throw e;
                }
            }
            return open();
        }

        /** After an opening that failed with {@code why}. {@code true} when the TV proved who it is at a new address. */
        private boolean findAgain(TvError why) throws TvError {
            Long last = soughtAt;
            boolean rests = last != null && clock.getAsLong() - last < limits.findAgainGapMs;
            PairedTv tv = tvs.get(id);
            if (!TvError.UNREACHABLE.equals(why.code) || why.refused || rests || tv == null || !awaited()) {
                return false;
            }
            if (network.current() == null || !family.mayHaveMoved(tv) || !awaited()) {
                return false;
            }
            Finding finding = new Finding(family, tv);
            long until = clock.getAsLong() + limits.searchMs;
            pool.execute(finding);
            InetAddress address = await(finding, until);
            soughtAt = clock.getAsLong();
            if (address == null || !awaited()) {
                return false;
            }
            if (!tvs.change(id, now -> now.withAddress(address.getHostAddress()))) {
                return false;
            }
            family.moved(tv, address);
            return true;
        }

        /** {@code null} when it was not found in time, or nobody waits any more. */
        private InetAddress await(Finding finding, long until) {
            try {
                while (awaited() && clock.getAsLong() < until) {
                    try {
                        return finding.address.get(TURN_POLL_MS, TimeUnit.MILLISECONDS);
                    } catch (TimeoutException e) {
                        // Still looking.
                    }
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } catch (ExecutionException e) {
                // It never ends with an error.
            } finally {
                finding.address.complete(null);
            }
            return null;
        }

        private TvLink open() throws TvError {
            usedAt = clock.getAsLong();
            int started;
            synchronized (this) {
                if (isOpen()) {
                    keepLooking();
                    return watcher.link;
                }
                started = round;
            }
            PairedTv tv = tvs.get(id);
            if (tv == null) {
                throw new TvError(TvError.UNKNOWN_TV);
            }
            if (network.current() == null) {
                throw new TvError(TvError.NO_NETWORK);
            }
            LinkWatcher next = new LinkWatcher(this);
            connecting = true;
            TvLink link;
            try {
                link = family.open(tv, next);
            } catch (TvError e) {
                synchronized (this) {
                    needsPairing = TvError.NOT_PAIRED.equals(e.code);
                    if (TvError.UNREACHABLE.equals(e.code)) {
                        keepLooking();
                    }
                }
                publish();
                throw e;
            } finally {
                connecting = false;
            }
            synchronized (this) {
                if (ended || started != round) {
                    link.close();
                    throw new TvError(TvError.UNREACHABLE);
                }
                next.link = link;
                watcher = next;
                needsPairing = false;
                power.opened();
                hears(next);
                cancelLook();
                keepLooking();
            }
            if (!link.tv().equals(tv)) {
                tvs.put(link.tv());
            }
            checkIdleLater();
            publish();
            link.kept();
            return link;
        }

        synchronized boolean isOpen() {
            return watcher != null && watcher.link.isOpen();
        }

        synchronized TvStatus status() {
            boolean open = isOpen();
            TvState told = open ? watcher.state : TvState.UNKNOWN;
            TvState now = new TvState(power.power(), told.app(), told.volume());
            return new TvStatus(open, !open && needsPairing, now, adb(), power.mode());
        }

        private String adb() {
            if (question != null && question.shown()) {
                return "pending";
            }
            try {
                return TvSessions.this.adb(tvs.get(id));
            } catch (TvError e) {
                return null;
            }
        }

        void closeLink() {
            letGo().run();
        }

        /** The connection is in use no more. What it returns closes it. */
        Runnable letGo() {
            TvLink link;
            synchronized (this) {
                round++;
                link = watcher == null ? null : watcher.link;
                watcher = null;
                power.leave();
            }
            endQuestion();
            return () -> {
                if (link != null) {
                    link.close();
                }
                publish();
            };
        }

        private void forgetLink(TvLink link) {
            synchronized (this) {
                if (watcher != null && watcher.link == link) {
                    watcher = null;
                    power.lost();
                }
            }
            link.close();
        }

        /** Whether this is the connection in use. One still opening is not. */
        synchronized boolean uses(LinkWatcher one) {
            return one.link != null && watcher == one;
        }

        /** Takes what this connection says of the power. {@code false} when it is not the one in use. */
        synchronized boolean hears(LinkWatcher one) {
            if (!uses(one)) {
                return false;
            }
            String now = one.state.power();
            if (!now.equals(one.power)) {
                one.power = now;
                power.told(now);
            }
            return true;
        }

        /** The TV ended this connection. {@code false} when it was not the one in use, so nothing changed. */
        synchronized boolean lost(LinkWatcher one, TvError why) {
            if (!uses(one)) {
                return false;
            }
            watcher = null;
            needsPairing = why != null && TvError.NOT_PAIRED.equals(why.code);
            power.lost();
            if (!needsPairing) {
                lookIn(0);
            }
            return true;
        }

        // --- the power, asked beside the commands -------------------------------------------------

        /** Starts asking, unless somebody already does or the session in use tells everything by itself. */
        private synchronized void keepLooking() {
            if (!looking && (!isOpen() || family.asksPower())) {
                lookIn(0);
            }
        }

        private synchronized void lookIn(long ms) {
            cancelLook();
            int next = lookRound;
            if (!visible || ended) {
                return;
            }
            try {
                timer.schedule(() -> pool.execute(() -> look(next)), ms, TimeUnit.MILLISECONDS);
                looking = true;
            } catch (RejectedExecutionException e) {
                // The app is closing.
            }
        }

        /** The question that waits is not asked, and the one that runs asks no other. */
        private void cancelLook() {
            lookRound++;
            looking = false;
        }

        /** The app is hidden: what is known grows old, and only a session that is still open goes on telling. */
        void stopLooking() {
            synchronized (this) {
                cancelLook();
                if (!isOpen()) {
                    power.leave();
                }
            }
            publish();
        }

        synchronized void forgetNetwork() {
            power.networkChanged();
        }

        /**
         * One question, and the next one after it while the remote is on the screen. A silence counts only when the phone was
         * on the same network from before the question until after it.
         */
        private void look(int mine) {
            int question;
            synchronized (this) {
                if (mine != lookRound) {
                    return;
                }
                question = power.ask();
            }
            LocalNetwork before = network.current();
            TvLook seen = TvLook.NOTHING;
            try {
                PairedTv tv = clock.getAsLong() - usedAt > limits.frontUsedMs ? null : tvs.get(id);
                seen = tv == null || before == null ? TvLook.NOTHING : family.look(tv);
            } catch (TvError | RuntimeException e) {
                // The list of TVs could not be read: nothing was learned.
            }
            if (seen == TvLook.SILENT && !before.equals(network.current())) {
                seen = TvLook.NOTHING;
            }
            TvLink dead = null;
            synchronized (this) {
                power.answered(question, seen, clock.getAsLong());
                if (power.state() == TvPower.State.OFF && isOpen()) {
                    dead = watcher.link;
                    watcher = null;
                }
                if (mine == lookRound) {
                    looking = false;
                    if (seen != TvLook.NOTHING && (!isOpen() || family.asksPower())) {
                        lookIn(power.silent() ? limits.lookAgainMs : limits.lookMs);
                    }
                }
            }
            if (dead != null) {
                dead.close();
            }
            publish();
        }

        void end() {
            synchronized (this) {
                ended = true;
            }
            endWait();
            empty();
            closeLink();
            executor.shutdown();
        }

        /** The event goes out under the lock, so an older state never arrives after a newer one. */
        void publish() {
            synchronized (this) {
                TvStatus now = status();
                if (
                    published != null &&
                    published.reachable == now.reachable &&
                    published.needsPairing == now.needsPairing &&
                    Objects.equals(published.adb, now.adb) &&
                    Objects.equals(published.mode, now.mode) &&
                    published.state.equals(now.state)
                ) {
                    return;
                }
                // Only the TV can repeat this one. A connection that opened or ended is always told at once.
                if (published != null && published.reachable && now.reachable && !states.tryUse()) {
                    publishLater();
                    return;
                }
                published = now;
                events.state(id, now);
            }
        }

        private void publishLater() {
            if (late) {
                return;
            }
            try {
                timer.schedule(
                    () -> {
                        synchronized (this) {
                            late = false;
                        }
                        publish();
                    },
                    1000 / limits.statesPerSecond,
                    TimeUnit.MILLISECONDS
                );
                late = true;
            } catch (RejectedExecutionException e) {
                // The app is closing: nobody is left to tell.
            }
        }
    }
}
