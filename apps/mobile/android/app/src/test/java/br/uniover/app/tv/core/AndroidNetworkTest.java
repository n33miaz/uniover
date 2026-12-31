package br.uniover.app.tv.core;

import static android.net.NetworkCapabilities.TRANSPORT_CELLULAR;
import static android.net.NetworkCapabilities.TRANSPORT_ETHERNET;
import static android.net.NetworkCapabilities.TRANSPORT_VPN;
import static android.net.NetworkCapabilities.TRANSPORT_WIFI;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;
import static org.robolectric.Shadows.shadowOf;

import android.content.Context;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import java.io.IOException;
import java.net.DatagramSocket;
import java.net.Socket;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

/** Which network of the phone reaches the TVs, with networks that exist only here. */
@RunWith(RobolectricTestRunner.class)
@Config(shadows = FakeConnectivity.class)
public class AndroidNetworkTest {

    private static final String WIFI = "192.168.40.23";
    private static final String CABLE = "192.168.60.7";
    private static final String MOBILE = "10.20.30.40";

    private final AtomicInteger changes = new AtomicInteger();
    private Context context;
    private AndroidNetwork network;

    @Before
    public void setUp() {
        FakeConnectivity.reset();
        context = RuntimeEnvironment.getApplication();
        network = new AndroidNetwork(context);
    }

    private static String address(AndroidNetwork network) {
        LocalNetwork now = network.current();
        return now == null ? null : now.address().getHostAddress();
    }

    private static Network mobileByDefault() {
        return FakeConnectivity.active = FakeConnectivity.connect(MOBILE, TRANSPORT_CELLULAR);
    }

    private void assertBinds(Network expected) throws IOException {
        try (Socket socket = new Socket(); DatagramSocket datagram = new DatagramSocket()) {
            network.bind(socket);
            network.bind(datagram);
            assertTrue(shadowOf(expected).isSocketBound(socket));
            assertTrue(shadowOf(expected).isSocketBound(datagram));
        }
    }

    @Test
    public void usesTheWifiWhenMobileDataIsTheDefault() throws Exception {
        Network mobile = mobileByDefault();
        Network wifi = FakeConnectivity.connect(WIFI, TRANSPORT_WIFI);
        assertEquals(WIFI, address(network));
        assertBinds(wifi);
        assertEquals(0, shadowOf(mobile).boundSocketCount());
    }

    @Test
    public void usesTheCableWhenMobileDataIsTheDefault() throws Exception {
        mobileByDefault();
        Network cable = FakeConnectivity.connect(CABLE, TRANSPORT_ETHERNET);
        assertEquals(CABLE, address(network));
        assertBinds(cable);
    }

    @Test
    public void usesAWifiThatIsNoDefaultOfAnything() throws Exception {
        Network wifi = FakeConnectivity.connect(WIFI, TRANSPORT_WIFI);
        assertEquals(WIFI, address(network));
        assertBinds(wifi);
    }

    @Test
    public void prefersTheDefaultOfWifiAndCable() throws Exception {
        Network wifi = FakeConnectivity.connect(WIFI, TRANSPORT_WIFI);
        Network cable = FakeConnectivity.connect(CABLE, TRANSPORT_ETHERNET);
        FakeConnectivity.active = cable;
        assertEquals(CABLE, address(network));
        assertBinds(cable);
        FakeConnectivity.active = wifi;
        assertEquals(WIFI, address(network));
        assertBinds(wifi);
    }

    @Test
    public void aSnapshotKeepsItsNetworkOrRefusesTheSocket() throws Exception {
        assertNull(network.snapshot());
        Network wifi = FakeConnectivity.active = FakeConnectivity.connect(WIFI, TRANSPORT_WIFI);
        NetworkAccess held = network.snapshot();
        Network cable = FakeConnectivity.active = FakeConnectivity.connect(CABLE, TRANSPORT_ETHERNET);
        assertEquals(CABLE, address(network));
        assertEquals(WIFI, held.current().address().getHostAddress());
        try (Socket socket = new Socket(); DatagramSocket datagram = new DatagramSocket()) {
            held.bind(socket);
            held.bind(datagram);
            assertTrue(shadowOf(wifi).isSocketBound(socket));
            assertTrue(shadowOf(wifi).isSocketBound(datagram));
            FakeConnectivity.readdress(wifi, "203.0.113.5");
            assertThrows(IOException.class, () -> held.bind(datagram));
            FakeConnectivity.disconnect(wifi);
            assertThrows(IOException.class, () -> held.bind(datagram));
        }
        assertEquals(0, shadowOf(cable).boundSocketCount());
    }

    @Test
    public void skipsAWifiWithoutAnAddress() throws Exception {
        FakeConnectivity.active = FakeConnectivity.connect(null, TRANSPORT_WIFI);
        assertNull(network.current());
        Network cable = FakeConnectivity.connect(CABLE, TRANSPORT_ETHERNET);
        assertEquals(CABLE, address(network));
        assertBinds(cable);
    }

    @Test
    public void hasNoNetworkWithMobileDataOnly() {
        mobileByDefault();
        assertNull(network.current());
        assertThrows(IOException.class, () -> network.bind(new Socket()));
        assertThrows(IOException.class, () -> network.bind(new DatagramSocket()));
    }

    @Test
    public void refusesUnderAVpnUnlessToldOtherwise() {
        FakeConnectivity.active = FakeConnectivity.connect("10.8.0.2", TRANSPORT_VPN, TRANSPORT_WIFI);
        FakeConnectivity.connect(WIFI, TRANSPORT_WIFI);
        assertFalse(AndroidNetwork.UNDER_VPN);
        assertNull(network.current());
        assertThrows(IOException.class, () -> network.bind(new Socket()));
        // Even then, the network is the Wi-Fi and not the VPN.
        assertEquals(WIFI, address(new AndroidNetwork(context, true)));
    }

    @Test
    public void noticesTheWifiThatGoesAndComesBackWithMobileDataAsTheDefault() {
        mobileByDefault();
        Network wifi = FakeConnectivity.connect(WIFI, TRANSPORT_WIFI);
        network.watch(changes::incrementAndGet);
        FakeConnectivity.tellDefault();
        FakeConnectivity.tellConnected(wifi);
        assertEquals("what is already there is no change", 0, changes.get());

        // Android may still list the network at the moment it says that it ended.
        FakeConnectivity.tellLost(wifi);
        assertEquals(1, changes.get());
        FakeConnectivity.disconnect(wifi);
        assertNull(network.current());

        Network again = FakeConnectivity.connect(WIFI, TRANSPORT_WIFI);
        FakeConnectivity.tellConnected(again);
        assertEquals(2, changes.get());
        assertEquals(WIFI, address(network));
    }

    @Test
    public void noticesAVpnThatStartsAndEnds() {
        Network wifi = FakeConnectivity.active = FakeConnectivity.connect(WIFI, TRANSPORT_WIFI);
        network.watch(changes::incrementAndGet);
        FakeConnectivity.active = FakeConnectivity.connect("10.8.0.2", TRANSPORT_VPN);
        FakeConnectivity.tellDefault();
        assertEquals(1, changes.get());
        FakeConnectivity.active = wifi;
        FakeConnectivity.tellDefault();
        assertEquals(2, changes.get());
    }

    @Test
    public void asksForWifiAndCableWithOrWithoutInternet() {
        network.watch(changes::incrementAndGet);
        assertEquals(1, FakeConnectivity.byRequest.size());
        NetworkRequest request = FakeConnectivity.byRequest.values().iterator().next();
        assertTrue(request.hasTransport(TRANSPORT_WIFI));
        assertTrue(request.hasTransport(TRANSPORT_ETHERNET));
        assertFalse(request.hasTransport(TRANSPORT_CELLULAR));
        assertFalse(request.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET));
    }

    @Test
    public void oneWatchEndsWithoutTheOther() {
        mobileByDefault();
        Network wifi = FakeConnectivity.connect(WIFI, TRANSPORT_WIFI);
        AtomicInteger ended = new AtomicInteger();
        AndroidNetwork.Watch first = network.watch(ended::incrementAndGet);
        AndroidNetwork.Watch second = network.watch(changes::incrementAndGet);
        first.stop();
        first.stop();
        FakeConnectivity.disconnect(wifi);
        FakeConnectivity.tellLost(wifi);
        assertEquals(0, ended.get());
        assertEquals(1, changes.get());
        second.stop();
        assertEquals(0, FakeConnectivity.callbacks());
    }
}
