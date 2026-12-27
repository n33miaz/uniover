package br.uniover.app.tv.core;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.content.ContextWrapper;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.function.BiConsumer;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.shadows.ShadowWifiManager;
import org.robolectric.util.ReflectionHelpers;

/** Service discovery over an Android discovery service that exists only here. */
@RunWith(RobolectricTestRunner.class)
@Config(shadows = { NsdBrowserTest.FakeNsd.class, NsdBrowserTest.FakeMulticastLock.class })
public class NsdBrowserTest {

    private static final String TYPE = "_androidtvremote2._tcp";

    /** What the fake services saw, and how they answer. */
    private static final List<String> events = new ArrayList<>();

    private static final List<NsdServiceInfo> announced = new ArrayList<>();
    private static BiConsumer<NsdServiceInfo, NsdManager.ResolveListener> resolver;
    private static RuntimeException refusal;
    private static RuntimeException stopRefusal;

    private final Search search = new Search();
    private Context context;
    private int sdk;

    @Before
    public void setUp() {
        events.clear();
        announced.clear();
        resolver = (info, listener) -> listener.onServiceResolved(info);
        refusal = null;
        stopRefusal = null;
        context = RuntimeEnvironment.getApplication();
        sdk = Build.VERSION.SDK_INT;
    }

    @After
    public void tearDown() {
        ReflectionHelpers.setStaticField(Build.VERSION.class, "SDK_INT", sdk);
        Thread.interrupted();
    }

    @Test
    public void reportsEveryAddressOfAResolvedService() throws Exception {
        NsdServiceInfo service = service("Living room");
        service.setHostAddresses(Arrays.asList(address(20), address(21)));
        announced.add(service);
        search.stopAfter = 2;

        browse();

        assertEquals(Arrays.asList("Living room@192.168.40.20", "Living room@192.168.40.21"), search.seen);
    }

    @Test
    public void beforeAndroid14ReportsTheSingleHost() throws Exception {
        ReflectionHelpers.setStaticField(Build.VERSION.class, "SDK_INT", Build.VERSION_CODES.TIRAMISU);
        NsdServiceInfo service = service("Bedroom");
        service.setHost(address(30));
        announced.add(service);
        search.stopAfter = 2;

        browse();

        assertEquals(Arrays.asList("Bedroom@192.168.40.30"), search.seen);
    }

    @Test
    public void aServiceThatFailsToResolveDoesNotBlockTheNext() throws Exception {
        announced.add(service("Broken"));
        announced.add(withAddress("Kitchen", 40));
        resolver = (info, listener) -> {
            if (info.getServiceName().equals("Broken")) {
                listener.onResolveFailed(info, NsdManager.FAILURE_INTERNAL_ERROR);
            } else {
                listener.onServiceResolved(info);
            }
        };
        search.stopAfter = 3;

        browse();

        assertEquals(Arrays.asList("Kitchen@192.168.40.40"), search.seen);
    }

    @Test
    public void aServiceThatNeverAnswersIsLeftAfterTheWait() throws Exception {
        announced.add(service("Silent"));
        announced.add(withAddress("Office", 50));
        resolver = (info, listener) -> {
            if (!info.getServiceName().equals("Silent")) {
                listener.onServiceResolved(info);
            }
        };
        search.stopAfter = 3;
        long start = System.nanoTime();

        browse();

        long waited = (System.nanoTime() - start) / 1_000_000;
        assertTrue("waited " + waited + " ms", waited >= 2_000);
        assertEquals(Arrays.asList("Office@192.168.40.50"), search.seen);
    }

    @Test
    public void holdsTheMulticastLockWhileItDiscovers() {
        search.stopAfter = 1;

        browse();

        assertEquals(Arrays.asList("acquire", "discover " + TYPE, "stop", "release"), events);
    }

    @Test
    public void aSearchAlreadyStoppedResolvesNothing() throws Exception {
        announced.add(withAddress("Late", 60));

        browse();

        assertTrue(search.seen.isEmpty());
        assertEquals(Arrays.asList("acquire", "discover " + TYPE, "stop", "release"), events);
    }

    @Test
    public void browsesWithoutAWifiService() throws Exception {
        context = new ContextWrapper(context) {
            @Override
            public Context getApplicationContext() {
                return this;
            }

            @Override
            public Object getSystemService(String name) {
                return Context.WIFI_SERVICE.equals(name) ? null : super.getSystemService(name);
            }
        };
        announced.add(withAddress("Cabled", 70));
        search.stopAfter = 2;

        browse();

        assertEquals(Arrays.asList("Cabled@192.168.40.70"), search.seen);
        assertEquals(Arrays.asList("discover " + TYPE, "stop"), events);
    }

    @Test
    public void anInterruptionEndsTheSearchAndStaysOnTheThread() {
        search.stopAfter = Integer.MAX_VALUE;
        Thread.currentThread().interrupt();

        browse();

        assertTrue(Thread.currentThread().isInterrupted());
        assertEquals(Arrays.asList("acquire", "discover " + TYPE, "stop", "release"), events);
    }

    @Test
    public void aRefusedDiscoveryReachesTheCallerAndFreesTheLock() {
        refusal = new IllegalArgumentException("bad type");
        stopRefusal = new IllegalArgumentException("listener not registered");

        RuntimeException thrown = assertThrows(IllegalArgumentException.class, this::browse);

        assertEquals("bad type", thrown.getMessage());
        assertEquals(Arrays.asList("acquire", "discover " + TYPE, "stop", "release"), events);
    }

    @Test
    public void aDiscoveryThatNeverStartedStopsQuietly() {
        stopRefusal = new IllegalArgumentException("listener not registered");
        search.stopAfter = 1;

        browse();

        assertFalse(Thread.currentThread().isInterrupted());
        assertEquals("release", events.get(events.size() - 1));
    }

    private void browse() {
        new NsdBrowser(context).browse(TYPE, search);
    }

    private static NsdServiceInfo service(String name) {
        NsdServiceInfo info = new NsdServiceInfo();
        info.setServiceName(name);
        info.setServiceType(TYPE);
        return info;
    }

    private static NsdServiceInfo withAddress(String name, int last) throws UnknownHostException {
        NsdServiceInfo info = service(name);
        info.setHostAddresses(Arrays.asList(address(last)));
        return info;
    }

    private static InetAddress address(int last) throws UnknownHostException {
        return InetAddress.getByAddress(new byte[] { (byte) 192, (byte) 168, 40, (byte) last });
    }

    /** Stops after being asked {@code stopAfter} times, so each test runs a fixed number of turns. */
    private static final class Search implements TvSearch {

        final List<String> seen = new ArrayList<>();
        int stopAfter;
        private int asked;

        @Override
        public boolean stopped() {
            return ++asked > stopAfter;
        }

        @Override
        public void found(String name, InetAddress address) {
            seen.add(name + "@" + address.getHostAddress());
        }
    }

    @Implements(NsdManager.class)
    public static class FakeNsd {

        @Implementation
        protected void discoverServices(String type, int protocol, NsdManager.DiscoveryListener listener) {
            events.add("discover " + type);
            if (refusal != null) {
                throw refusal;
            }
            announced.forEach(listener::onServiceFound);
        }

        @Implementation
        protected void stopServiceDiscovery(NsdManager.DiscoveryListener listener) {
            events.add("stop");
            if (stopRefusal != null) {
                throw stopRefusal;
            }
        }

        @Implementation
        protected void resolveService(NsdServiceInfo service, NsdManager.ResolveListener listener) {
            resolver.accept(service, listener);
        }
    }

    @Implements(WifiManager.MulticastLock.class)
    public static class FakeMulticastLock extends ShadowWifiManager.ShadowMulticastLock {

        @Implementation
        public synchronized void acquire() {
            events.add("acquire");
        }

        @Implementation
        public synchronized void release() {
            events.add("release");
        }
    }
}
