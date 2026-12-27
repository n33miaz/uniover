package br.uniover.app.tv.core;

import java.net.InetAddress;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Collectors;

/** One search of {@link TvSessions}: the TVs it found, the ids they were told with, and how it ends. */
final class Search {

    private final TvSessions sessions;
    final CompletableFuture<List<FoundTv>> answer = new CompletableFuture<>();
    private final Map<InetAddress, TvSessions.Seen> found = new LinkedHashMap<>();
    /** The id of the TV at each address: the one of the paired TV that proved itself, or a new one. */
    private final Map<InetAddress, String> ids = new HashMap<>();
    /** The address each id stands for: a TV may have two, as one on the cable and on the Wi-Fi. */
    private final Map<String, InetAddress> owners = new HashMap<>();
    /** The families still searching and the TVs still asked who they are. */
    private int running;
    private volatile boolean stopped;

    Search(TvSessions sessions, int families) {
        this.sessions = sessions;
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
        synchronized (sessions) {
            synchronized (this) {
                if (stopped || !sessions.rule.allows(address)) {
                    return;
                }
                TvSessions.Seen before = found.get(address);
                TvSessions.Seen now =
                    new TvSessions.Seen(family.id(), address, TvSessions.cleanName(name), sessions.clock.getAsLong());
                if (before == null) {
                    found.put(address, now);
                    running++;
                    sessions.pool.execute(() -> recognize(family, address));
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
    private void tell(TvSessions.Seen tv) {
        FoundTv told = list(tv);
        if (told != null) {
            sessions.events.found(told);
        }
    }

    /** The TV as the page sees it, or {@code null} when it is already there by another address. */
    private FoundTv list(TvSessions.Seen tv) {
        String id = ids.computeIfAbsent(tv.address(), address -> UUID.randomUUID().toString());
        InetAddress owner = owners.putIfAbsent(id, tv.address());
        if (owner != null && !owner.equals(tv.address())) {
            return null;
        }
        sessions.seen.put(id, tv);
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
        synchronized (sessions) {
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
        for (PairedTv tv : sessions.tvs.all()) {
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
        synchronized (sessions) {
            synchronized (this) {
                if (stopped) {
                    return;
                }
                stopped = true;
            }
            sessions.search = null;
            sessions.searchEndedAt = sessions.clock.getAsLong();
            if (why == null) {
                sessions.forgetOld();
                List<FoundTv> list = found
                    .values()
                    .stream()
                    .map(this::list)
                    .filter(Objects::nonNull)
                    .collect(Collectors.toList());
                sessions.pool.execute(() -> answer.complete(list));
                return;
            }
        }
        answer.completeExceptionally(why);
    }
}
