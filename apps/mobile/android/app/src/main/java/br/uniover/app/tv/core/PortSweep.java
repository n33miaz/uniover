package br.uniover.app.tv.core;

import java.net.InetAddress;
import java.util.ArrayList;
import java.util.List;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;

/** Asks each address of the phone's /24, once, whether a port answers. */
public final class PortSweep {

    private PortSweep() {}

    public static void run(Dialer dialer, int port, TvLimits limits, TvSearch search) {
        Queue<InetAddress> hosts = new ConcurrentLinkedQueue<>(AddressRules.searchable(dialer.network()));
        List<Thread> threads = new ArrayList<>();
        for (int i = 0; i < limits.sweepThreads; i++) {
            Thread thread = new Thread(() -> probe(dialer, port, limits, search, hosts), "tv-sweep");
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

    private static void probe(Dialer dialer, int port, TvLimits limits, TvSearch search, Queue<InetAddress> hosts) {
        for (InetAddress host = hosts.poll(); host != null && !search.stopped(); host = hosts.poll()) {
            try {
                Dialer.closeQuietly(dialer.open(host, port, limits.sweepTimeoutMs));
                search.found(null, host);
            } catch (TvError e) {
                // Nobody there.
            }
        }
    }
}
