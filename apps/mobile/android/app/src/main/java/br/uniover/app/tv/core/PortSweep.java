package br.uniover.app.tv.core;

import java.net.InetAddress;
import java.util.ArrayList;
import java.util.List;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;

/**
 * Asks each address of the phone's /24 whether a port answers. One that stays silent, as a TV that saves power may, is asked
 * again after all the others, in the time the search still has.
 */
public final class PortSweep {

    /** {@code pass}: which time this address is asked, from 1. */
    private record Ask(InetAddress host, int pass) {}

    private PortSweep() {}

    public static void run(Dialer dialer, int port, TvLimits limits, TvSearch search) {
        Queue<Ask> asks = new ConcurrentLinkedQueue<>();
        for (InetAddress host : AddressRules.searchable(dialer.network())) {
            asks.add(new Ask(host, 1));
        }
        List<Thread> threads = new ArrayList<>();
        for (int i = 0; i < limits.sweepThreads; i++) {
            Thread thread = new Thread(() -> probe(dialer, port, limits, search, asks), "tv-sweep");
            thread.setDaemon(true);
            thread.start();
            threads.add(thread);
        }
        for (Thread thread : threads) {
            try {
                thread.join();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }
    }

    private static void probe(Dialer dialer, int port, TvLimits limits, TvSearch search, Queue<Ask> asks) {
        for (Ask ask = asks.poll(); ask != null && !search.stopped(); ask = asks.poll()) {
            try {
                Dialer.closeQuietly(dialer.open(ask.host(), port, limits.sweepTimeoutMs));
                search.found(null, ask.host());
            } catch (TvError e) {
                if (e.silent && ask.pass() < limits.sweepPasses) {
                    asks.add(new Ask(ask.host(), ask.pass() + 1));
                }
            }
        }
    }
}
