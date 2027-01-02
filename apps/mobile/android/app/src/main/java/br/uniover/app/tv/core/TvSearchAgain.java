package br.uniover.app.tv.core;

import java.net.InetAddress;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.LongSupplier;

/** Looks for one paired TV at another address, for the work that waits for it on the thread of its lane. */
final class TvSearchAgain {

    /** What this search needs from the sessions and from the lane of the TV. */
    interface Host {
        /** {@code false} when nobody waits for this TV any more. */
        boolean awaited();
        /** {@code false} without a network of the home. */
        boolean atHome();
        /** Beside the thread of the TV. */
        void beside(Runnable work);
    }

    private final String id;
    private final TvFamily family;
    private final PairedTvs tvs;
    private final AddressRules.Check rule;
    private final TvLimits limits;
    private final LongSupplier clock;
    private final Host host;
    /** When this TV was last searched for at another address. */
    private volatile Long soughtAt;

    TvSearchAgain(TvSessions sessions, String id, TvFamily family, Host host) {
        this.id = id;
        this.family = family;
        this.host = host;
        tvs = sessions.tvs;
        rule = sessions.rule;
        limits = sessions.limits;
        clock = sessions.clock;
    }

    /** After an opening that failed with {@code why}. {@code true} when the TV proved who it is at a new address. */
    boolean findAgain(TvError why, TimeLeft left) throws TvError {
        if (left.ended()) {
            return false;
        }
        Long last = soughtAt;
        boolean rests = last != null && clock.getAsLong() - last < limits.findAgainGapMs;
        PairedTv tv = tvs.get(id);
        boolean silent = TvError.UNREACHABLE.equals(why.code);
        boolean unpaired = TvError.NOT_PAIRED.equals(why.code);
        if (!(silent || unpaired) || why.refused || rests || tv == null || !host.awaited()) {
            return false;
        }
        if (!host.atHome()) {
            return false;
        }
        // A TV that needs a new pairing is not looked for, unless it only looks like one: another device has its address.
        boolean moved = unpaired ? family.isAnotherAt(tv, left) : family.mayHaveMoved(tv, left);
        if (!moved || !host.awaited()) {
            return false;
        }
        long until = clock.getAsLong() + left.atMost(limits.searchMs);
        Finding finding = new Finding(family, tv, new TimeLeft(clock, until));
        host.beside(finding);
        InetAddress address = await(finding, until);
        soughtAt = clock.getAsLong();
        if (address == null || !host.awaited()) {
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
            while (host.awaited() && clock.getAsLong() < until) {
                try {
                    return finding.address.get(TvSessions.TURN_POLL_MS, TimeUnit.MILLISECONDS);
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
            finding.time.end(TvError.CANCELLED);
        }
        return null;
    }

    /** The search of a family, for one paired TV. It ends at the first address where the TV proves who it is. */
    private final class Finding implements TvSearch, Runnable {

        /** {@code null} when the TV has no other address, or the search ended without it. */
        final CompletableFuture<InetAddress> address = new CompletableFuture<>();
        private final TvFamily family;
        private final PairedTv tv;
        /** Its own, so that it ends with the search and closes what still asks a device. */
        private final TimeLeft time;
        private final Set<InetAddress> asked = ConcurrentHashMap.newKeySet();

        Finding(TvFamily family, PairedTv tv, TimeLeft time) {
            this.family = family;
            this.tv = tv;
            this.time = time;
        }

        @Override
        public TimeLeft left() {
            return time;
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
            if (stopped() || !rule.allows(candidate) || !asked.add(candidate) || !family.proves(tv, candidate, time)) {
                return;
            }
            // Back where it was: opening it again now could make it ask again.
            address.complete(candidate.getHostAddress().equals(tv.address()) ? null : candidate);
        }
    }
}
