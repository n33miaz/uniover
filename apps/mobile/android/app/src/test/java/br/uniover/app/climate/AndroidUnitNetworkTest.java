package br.uniover.app.climate;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.RouteInfo;
import android.net.wifi.WifiNetworkSpecifier;
import br.uniover.app.tv.core.TvError;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.shadows.ShadowConnectivityManager;
import org.robolectric.shadows.ShadowNetwork;
import org.robolectric.util.ReflectionHelpers;
import org.robolectric.util.ReflectionHelpers.ClassParameter;

/** What the app asks of Android for the network of a unit, and that it always gives it back. */
@RunWith(RobolectricTestRunner.class)
@Config(shadows = AndroidUnitNetworkTest.FakeRequests.class)
public class AndroidUnitNetworkTest {

    private static final List<NetworkRequest> requests = new ArrayList<>();
    private static final List<ConnectivityManager.NetworkCallback> registered = new ArrayList<>();
    private static Consumer<ConnectivityManager.NetworkCallback> android;

    private final Context context = RuntimeEnvironment.getApplication();
    private final AndroidUnitNetwork network = new AndroidUnitNetwork(context, 29);
    private final Network unit = ShadowNetwork.newInstance(7);

    @Before
    public void setUp() {
        requests.clear();
        registered.clear();
        android = callback -> {};
    }

    private static InetAddress ip(String address) {
        try {
            return InetAddress.getByName(address);
        } catch (java.net.UnknownHostException e) {
            throw new IllegalStateException(e);
        }
    }

    /** Android has no public constructor for these. */
    private static LinkProperties link() {
        LinkProperties link = new LinkProperties();
        link.setLinkAddresses(
            List.of(
                ReflectionHelpers.callConstructor(
                    LinkAddress.class,
                    ClassParameter.from(InetAddress.class, ip("192.168.1.2")),
                    ClassParameter.from(int.class, 24)
                )
            )
        );
        RouteInfo route = ReflectionHelpers.callConstructor(
            RouteInfo.class,
            ClassParameter.from(InetAddress.class, ip("192.168.1.1"))
        );
        ReflectionHelpers.callInstanceMethod(link, "addRoute", ClassParameter.from(RouteInfo.class, route));
        return link;
    }

    private String join(long waitMs) {
        try {
            network.join(waitMs);
            return "ok";
        } catch (TvError e) {
            return e.code;
        }
    }

    @Test
    public void asksAndroidForTheNetworkOfAUnitAndUsesOnlyThatOne() throws Exception {
        android = callback -> {
            callback.onAvailable(unit);
            // Without an address yet.
            callback.onLinkPropertiesChanged(unit, new LinkProperties());
            callback.onLinkPropertiesChanged(unit, link());
        };
        assertEquals("ok", join(5_000));
        assertEquals("192.168.1.2", network.current().address().getHostAddress());
        assertEquals(List.of(ip("192.168.1.1")), network.current().gateways());
        try (DatagramSocket socket = new DatagramSocket()) {
            network.bind(socket);
            assertTrue(shadowOf(unit).isSocketBound(socket));
        }
        NetworkRequest request = requests.get(0);
        assertTrue(request.getNetworkSpecifier() instanceof WifiNetworkSpecifier);
        assertTrue(request.hasTransport(NetworkCapabilities.TRANSPORT_WIFI));
        assertFalse(request.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET));
        network.release();
        network.release();
        assertTrue(registered.isEmpty());
        assertThrows(java.io.IOException.class, () -> network.bind(new DatagramSocket()));
    }

    @Test
    public void aRefusalOrNoNetworkInTimeIsSaid() {
        android = ConnectivityManager.NetworkCallback::onUnavailable;
        assertEquals(ClimateCodes.JOIN_REFUSED, join(5_000));
        network.release();
        android = callback -> {};
        assertEquals(ClimateCodes.JOIN_REFUSED, join(1));
        network.release();
        assertTrue(registered.isEmpty());
    }

    @Test
    public void aReleaseEndsTheWait() {
        android = callback -> network.release();
        assertEquals(TvError.CANCELLED, join(5_000));
        assertTrue(registered.isEmpty());
    }

    @Test
    public void anAndroidThatDoesNotLetTheAppAskIsAFailure() {
        android = callback -> {
            registered.remove(callback);
            throw new SecurityException();
        };
        assertEquals(TvError.FAILED, join(5_000));
        network.release();
    }

    @Test
    public void onAndroid8And9ThePersonJoinsIt() {
        AndroidUnitNetwork old = new AndroidUnitNetwork(context, 28);
        assertEquals(ClimateCodes.JOIN_BY_HAND, assertThrows(TvError.class, () -> old.join(5_000)).code);
        old.release();
        assertTrue(requests.isEmpty());
    }

    @Implements(ConnectivityManager.class)
    public static class FakeRequests extends ShadowConnectivityManager {

        @Implementation
        @Override
        protected void requestNetwork(NetworkRequest request, ConnectivityManager.NetworkCallback callback) {
            requests.add(request);
            registered.add(callback);
            android.accept(callback);
        }

        /** As Android does, it refuses what is not registered. */
        @Implementation
        @Override
        protected void unregisterNetworkCallback(ConnectivityManager.NetworkCallback callback) {
            if (!registered.remove(callback)) {
                throw new IllegalArgumentException("not registered");
            }
        }
    }
}
