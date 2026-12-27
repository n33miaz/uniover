package br.uniover.app.climate;

import br.uniover.app.climate.ClimateState.Reading;
import br.uniover.app.climate.gree.GreeSetup;
import br.uniover.app.tv.core.FoundTv;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.SlidingLimit;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvIdentity;
import br.uniover.app.tv.core.TvSessions;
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

/** The units of the last search and the ones this phone connected, by opaque ids. Every failure is a {@link TvError}. */
final class ClimateUnits implements AutoCloseable {

    /** One search, and one delivery of the Wi-Fi of the home, at a time. No id of the page equals these. */
    private static final Object SEARCH = new Object();
    private static final Object WIFI = new Object();

    /** A unit of a search. Its address means nothing in another network. */
    private record Seen(String name, String identity, InetAddress address, LocalNetwork network, long at) {}

    private interface Work {
        Reading on(PairedTv unit) throws TvError;
    }

    private final ClimateFamily family;
    private final GreeSetup setup;
    private final PairedTvs units;
    private final NetworkAccess network;
    private final ClimateLimits limits;
    private final LongSupplier clock;
    private final SlidingLimit searches;
    private final SlidingLimit attempts;
    private final Map<String, Seen> seen = new ConcurrentHashMap<>();
    /** What is being done now: a second request for the same thing is refused, never kept for later. */
    private final Set<Object> busy = ConcurrentHashMap.newKeySet();
    private final ExecutorService pool = Executors.newCachedThreadPool(work -> {
        Thread thread = new Thread(work, "climate");
        thread.setDaemon(true);
        return thread;
    });
    private volatile boolean visible = true;

    ClimateUnits(
        ClimateFamily family,
        GreeSetup setup,
        PairedTvs units,
        NetworkAccess network,
        ClimateLimits limits,
        LongSupplier clock
    ) {
        this.family = family;
        this.setup = setup;
        this.units = units;
        this.network = network;
        this.limits = limits;
        this.clock = clock;
        searches = new SlidingLimit(1, limits.searchGapMs, clock);
        attempts = new SlidingLimit(limits.attempts, limits.attemptWindowMs, clock);
    }

    String family() {
        return family.id();
    }

    List<PairedTv> list() throws TvError {
        return units.all();
    }

    // --- search and connection ----------------------------------------------------------------------

    CompletableFuture<List<FoundTv>> search() {
        return alone(SEARCH, () -> {
            LocalNetwork now = present();
            if (!searches.tryUse()) {
                throw new TvError(TvError.RATE_LIMITED);
            }
            Map<String, Seen> found = new LinkedHashMap<>();
            family.search((name, identity, address) -> {
                found.putIfAbsent(identity, new Seen(TvSessions.cleanName(name), identity, address, now, clock.getAsLong()));
                return found.size() < limits.foundMax;
            });
            seen.values().removeIf(this::isOld);
            List<FoundTv> list = new ArrayList<>();
            for (Seen unit : found.values()) {
                PairedTv known = withIdentity(unit.identity());
                String id = known != null && family.proves(known, unit.address()) ? known.id() : UUID.randomUUID().toString();
                seen.put(id, unit);
                list.add(new FoundTv(id, family.id(), unit.name()));
            }
            return list;
        });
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
    CompletableFuture<PairedTv> connect(String foundId) {
        return alone(foundId, () -> {
            LocalNetwork now = present();
            Seen found = foundId == null ? null : seen.get(foundId);
            if (found == null || isOld(found) || !found.network().equals(now)) {
                throw new TvError(TvError.NOT_FOUND);
            }
            attempt();
            PairedTv made = family.connect(found.address());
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

    /** Tells a unit that is not on the Wi-Fi yet which one is the one of the home. */
    CompletableFuture<Void> sendWifi(String wifi, String password) {
        return alone(WIFI, () -> {
            shown();
            attempt();
            setup.send(wifi, password);
            return null;
        });
    }

    private void attempt() throws TvError {
        if (!attempts.tryUse()) {
            throw new TvError(TvError.RATE_LIMITED);
        }
    }

    // --- the units of this phone --------------------------------------------------------------------

    CompletableFuture<Reading> read(String id) {
        return reach(id, family::read);
    }

    CompletableFuture<Reading> apply(String id, ClimateState wanted) {
        return reach(id, unit -> family.apply(unit, wanted));
    }

    /**
     * A unit that did not answer at its address may have another one. {@link TvError#UNREACHABLE} says that nothing was sent,
     * so what was asked still goes only once.
     */
    private CompletableFuture<Reading> reach(String id, Work work) {
        return alone(id, () -> {
            PairedTv unit = unit(id);
            present();
            try {
                return work.on(unit);
            } catch (TvError e) {
                if (!TvError.UNREACHABLE.equals(e.code)) {
                    throw e;
                }
            }
            String address = find(unit).getHostAddress();
            units.change(id, kept -> kept.withAddress(address));
            return work.on(unit.withAddress(address));
        });
    }

    private InetAddress find(PairedTv unit) throws TvError {
        InetAddress[] address = new InetAddress[1];
        family.search((name, identity, from) -> {
            address[0] = identity.equals(family.identity(unit)) ? from : null;
            return address[0] == null;
        });
        if (address[0] == null) {
            throw new TvError(TvError.UNREACHABLE);
        }
        if (!family.proves(unit, address[0])) {
            // It is there with another key, as after a reset: connecting asks for the new one.
            throw new TvError(TvError.NOT_PAIRED);
        }
        return address[0];
    }

    CompletableFuture<Void> forget(String id) {
        return alone(id, () -> {
            PairedTv unit = unit(id);
            units.remove(id);
            family.forget(unit);
            return null;
        });
    }

    CompletableFuture<String> accountHash(String id, String account) {
        return run(() -> {
            PairedTv unit = unit(id);
            return TvIdentity.hash(account, unit.family(), family.identity(unit));
        });
    }

    private PairedTv unit(String id) throws TvError {
        PairedTv unit = id == null ? null : units.get(id);
        if (unit == null) {
            throw new TvError(ClimateCodes.UNKNOWN_UNIT);
        }
        return unit;
    }

    // --- when something may be done -----------------------------------------------------------------

    private void shown() throws TvError {
        if (!visible) {
            throw new TvError(TvError.HIDDEN);
        }
    }

    private LocalNetwork present() throws TvError {
        shown();
        LocalNetwork now = network.current();
        if (now == null) {
            throw new TvError(TvError.NO_NETWORK);
        }
        return now;
    }

    private <T> CompletableFuture<T> alone(Object what, Callable<T> work) {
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

    void setVisible(boolean now) {
        visible = now;
    }

    /** The page that asked is gone. */
    void cancelPending() {
        setup.cancel();
    }

    @Override
    public void close() {
        cancelPending();
        pool.shutdown();
    }
}
