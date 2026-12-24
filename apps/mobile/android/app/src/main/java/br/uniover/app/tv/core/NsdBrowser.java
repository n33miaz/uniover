package br.uniover.app.tv.core;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import java.net.InetAddress;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

/** Service discovery of Android. Older versions resolve one service at a time, so they wait in line here. */
final class NsdBrowser implements ServiceBrowser {

    private static final long POLL_MS = 100;
    private static final long RESOLVE_MS = 2_000;

    private final NsdManager services;
    private final WifiManager wifi;

    NsdBrowser(Context context) {
        services = context.getSystemService(NsdManager.class);
        wifi = context.getApplicationContext().getSystemService(WifiManager.class);
    }

    @Override
    public void browse(String type, TvSearch search) {
        BlockingQueue<NsdServiceInfo> found = new LinkedBlockingQueue<>();
        NsdManager.DiscoveryListener listener = new Listener(found);
        // Without the lock, Android before 13 may drop the answers, which arrive by multicast.
        WifiManager.MulticastLock lock = wifi == null ? null : wifi.createMulticastLock("uniover-tv");
        if (lock != null) {
            lock.acquire();
        }
        try {
            services.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, listener);
            while (!search.stopped()) {
                NsdServiceInfo service = found.poll(POLL_MS, TimeUnit.MILLISECONDS);
                if (service != null) {
                    resolve(service, search);
                }
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } finally {
            try {
                services.stopServiceDiscovery(listener);
            } catch (IllegalArgumentException e) {
                // It never started.
            }
            if (lock != null) {
                lock.release();
            }
        }
    }

    @SuppressWarnings("deprecation") // The replacement only exists from Android 14 on.
    private void resolve(NsdServiceInfo service, TvSearch search) throws InterruptedException {
        CountDownLatch answered = new CountDownLatch(1);
        services.resolveService(
            service,
            new NsdManager.ResolveListener() {
                @Override
                public void onResolveFailed(NsdServiceInfo info, int error) {
                    answered.countDown();
                }

                @Override
                public void onServiceResolved(NsdServiceInfo info) {
                    List<InetAddress> hosts = Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE
                        ? info.getHostAddresses()
                        : Collections.singletonList(info.getHost());
                    for (InetAddress host : hosts) {
                        search.found(info.getServiceName(), host);
                    }
                    answered.countDown();
                }
            }
        );
        answered.await(RESOLVE_MS, TimeUnit.MILLISECONDS);
    }

    private static final class Listener implements NsdManager.DiscoveryListener {

        private final BlockingQueue<NsdServiceInfo> found;

        Listener(BlockingQueue<NsdServiceInfo> found) {
            this.found = found;
        }

        @Override
        public void onServiceFound(NsdServiceInfo service) {
            found.add(service);
        }

        @Override
        public void onServiceLost(NsdServiceInfo service) {}

        @Override
        public void onDiscoveryStarted(String type) {}

        @Override
        public void onDiscoveryStopped(String type) {}

        @Override
        public void onStartDiscoveryFailed(String type, int error) {}

        @Override
        public void onStopDiscoveryFailed(String type, int error) {}
    }
}
