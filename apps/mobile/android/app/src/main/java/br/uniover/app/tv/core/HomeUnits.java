package br.uniover.app.tv.core;

import java.net.InetAddress;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.function.LongSupplier;
import java.util.function.Predicate;
import java.util.function.UnaryOperator;

/** The units of the last search and the ones this phone connected, by opaque ids. Every failure is a {@link TvError}. */
public abstract class HomeUnits implements AutoCloseable {

    public static final String UNKNOWN_UNIT = "unknown_unit";

    /** One search at a time. No id of the page equals this. */
    private static final Object SEARCH = new Object();

    /** A unit of a search. Its address means nothing in another network. */
    protected record Seen(
        String name,
        String identity,
        InetAddress address,
        Map<String, String> data,
        LocalNetwork network,
        long at
    ) {}

    protected interface Shape<T> {
        T of(String id, Seen unit);
    }

    protected interface Connection {
        /** The answer has no id yet. */
        PairedTv to(Seen unit) throws TvError;
    }

    private final UnitFamily family;
    private final PairedTvs units;
    private final NetworkAccess network;
    private final UnitLimits limits;
    private final LongSupplier clock;
    private final SlidingLimit searches;
    private final SlidingLimit attempts;
    private final Map<String, Seen> seen = new ConcurrentHashMap<>();
    /** What is being done now: a second request for the same thing is refused, never kept for later. */
    private final Set<Object> busy = ConcurrentHashMap.newKeySet();
    private final ExecutorService pool = Executors.newCachedThreadPool(work -> {
        Thread thread = new Thread(work, "unit");
        thread.setDaemon(true);
        return thread;
    });
    private volatile boolean visible = true;

    protected HomeUnits(UnitFamily family, PairedTvs units, NetworkAccess network, UnitLimits limits, LongSupplier clock) {
        this.family = family;
        this.units = units;
        this.network = network;
        this.limits = limits;
        this.clock = clock;
        searches = new SlidingLimit(1, limits.searchGapMs, clock);
        attempts = new SlidingLimit(limits.attempts, limits.attemptWindowMs, clock);
    }

    public final String family() {
        return family.id();
    }

    public final List<PairedTv> list() throws TvError {
        return units.all();
    }

    // --- search and connection ----------------------------------------------------------------------

    protected final <T> CompletableFuture<List<T>> search(Shape<T> shape) {
        return alone(SEARCH, () -> {
            LocalNetwork now = present();
            if (!searches.tryUse()) {
                throw new TvError(TvError.RATE_LIMITED);
            }
            List<Seen> found = listen(now, identity -> true, limits.foundMax);
            seen.values().removeIf(this::isOld);
            List<T> list = new ArrayList<>();
            for (Seen unit : found) {
                PairedTv known = withIdentity(unit.identity());
                String id = known != null && family.proves(known, unit.address()) ? known.id() : UUID.randomUUID().toString();
                seen.put(id, unit);
                list.add(shape.of(id, unit));
            }
            return list;
        });
    }

    /** Where the network has this unit now, by what the unit says of itself; {@code null} when it says nothing. */
    protected final Seen lookFor(PairedTv unit) throws TvError {
        List<Seen> found = listen(network.current(), family.identity(unit)::equals, 1);
        return found.isEmpty() ? null : found.get(0);
    }

    private List<Seen> listen(LocalNetwork now, Predicate<String> wanted, int max) throws TvError {
        Map<String, Seen> found = new LinkedHashMap<>();
        family.search(
            new UnitFamily.Search() {
                @Override
                public boolean found(String name, String identity, InetAddress address) {
                    return found(name, identity, address, Map.of());
                }

                @Override
                public boolean found(String name, String identity, InetAddress address, Map<String, String> data) {
                    if (wanted.test(identity)) {
                        String clean = TvSessions.cleanName(name);
                        found.putIfAbsent(identity, new Seen(clean, identity, address, data, now, clock.getAsLong()));
                    }
                    return found.size() < max;
                }
            }
        );
        return new ArrayList<>(found.values());
    }

    private boolean isOld(Seen unit) {
        return clock.getAsLong() - unit.at() > limits.foundTtlMs;
    }

    private PairedTv withIdentity(String identity) throws TvError {
        for (PairedTv unit : units.all()) {
            if (family.identity(unit).equals(identity)) {
                return unit;
            }
        }
        return null;
    }

    /** {@code foundId}: of a search. A unit that was already connected keeps its id. */
    protected final CompletableFuture<PairedTv> connect(String foundId, Connection connection) {
        return alone(foundId, () -> {
            LocalNetwork now = present();
            Seen found = foundId == null ? null : seen.get(foundId);
            if (found == null || isOld(found) || !found.network().equals(now)) {
                throw new TvError(TvError.NOT_FOUND);
            }
            attempt();
            PairedTv made = connection.to(found);
            // Two searches give two ids to one unit, and both may be connecting: the second one finds what the first kept.
            synchronized (units) {
                PairedTv known = withIdentity(family.identity(made));
                String id = known == null ? UUID.randomUUID().toString() : known.id();
                String name = TvSessions.cleanName(made.name());
                PairedTv unit = new PairedTv(id, made.family(), name, made.address(), made.mac(), made.data());
                units.put(unit);
                return unit;
            }
        });
    }

    protected final void attempt() throws TvError {
        if (!attempts.tryUse()) {
            throw new TvError(TvError.RATE_LIMITED);
        }
    }

    // --- the units of this phone --------------------------------------------------------------------

    protected final void change(String id, UnaryOperator<PairedTv> change) throws TvError {
        units.change(id, change);
    }

    public final CompletableFuture<Void> forget(String id) {
        return alone(id, () -> {
            PairedTv unit = unit(id);
            units.remove(id);
            family.forget(unit);
            return null;
        });
    }

    public final CompletableFuture<String> accountHash(String id, String account) {
        return run(() -> {
            PairedTv unit = unit(id);
            return TvIdentity.hash(account, unit.family(), family.identity(unit));
        });
    }

    protected final PairedTv unit(String id) throws TvError {
        PairedTv unit = id == null ? null : units.get(id);
        if (unit == null) {
            throw new TvError(UNKNOWN_UNIT);
        }
        return unit;
    }

    // --- when something may be done -----------------------------------------------------------------

    protected final void shown() throws TvError {
        if (!visible) {
            throw new TvError(TvError.HIDDEN);
        }
    }

    protected final LocalNetwork present() throws TvError {
        shown();
        LocalNetwork now = network.current();
        if (now == null) {
            throw new TvError(TvError.NO_NETWORK);
        }
        return now;
    }

    protected final <T> CompletableFuture<T> alone(Object what, Callable<T> work) {
        Object key = Objects.requireNonNullElse(what, "");
        if (!busy.add(key)) {
            return CompletableFuture.failedFuture(new TvError(TvError.BUSY));
        }
        return run(() -> {
            try {
                return work.call();
            } finally {
                // Before the answer: who hears it may ask for the next thing.
                busy.remove(key);
            }
        });
    }

    private <T> CompletableFuture<T> run(Callable<T> work) {
        CompletableFuture<T> answer = new CompletableFuture<>();
        try {
            pool.execute(() -> {
                try {
                    answer.complete(work.call());
                } catch (TvError e) {
                    answer.completeExceptionally(e);
                } catch (Exception e) {
                    answer.completeExceptionally(new TvError(TvError.FAILED));
                }
            });
        } catch (RejectedExecutionException e) {
            answer.completeExceptionally(new TvError(TvError.CANCELLED));
        }
        return answer;
    }

    // --- life of the page and of the app ------------------------------------------------------------

    public final void setVisible(boolean now) {
        visible = now;
    }

    /** The page that asked is gone. */
    public void cancelPending() {}

    @Override
    public final void close() {
        cancelPending();
        pool.shutdown();
    }
}
