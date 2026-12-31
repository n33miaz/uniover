package br.uniover.app.tv.core;

import static org.robolectric.Shadows.shadowOf;

import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import java.net.InetAddress;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.shadows.ShadowConnectivityManager;
import org.robolectric.shadows.ShadowNetwork;
import org.robolectric.shadows.ShadowNetworkCapabilities;
import org.robolectric.util.ReflectionHelpers;
import org.robolectric.util.ReflectionHelpers.ClassParameter;

/** The networks of the phone and which one is the default. The tests say when Android calls back. */
@Implements(ConnectivityManager.class)
public class FakeConnectivity extends ShadowConnectivityManager {

    private record State(NetworkCapabilities kind, LinkProperties link) {}

    private static final Map<Network, State> networks = new LinkedHashMap<>();
    static final List<ConnectivityManager.NetworkCallback> byDefault = new ArrayList<>();
    static final Map<ConnectivityManager.NetworkCallback, NetworkRequest> byRequest = new LinkedHashMap<>();
    static Network active;
    private static int ids = 100;

    public static void reset() {
        networks.clear();
        byDefault.clear();
        byRequest.clear();
        active = null;
    }

    /** {@code own}: the address of the phone there, on a /24; {@code null} for none yet. */
    static Network connect(String own, int... transports) {
        NetworkCapabilities kind = ShadowNetworkCapabilities.newInstance();
        for (int transport : transports) {
            shadowOf(kind).addTransportType(transport);
        }
        Network network = ShadowNetwork.newInstance(ids++);
        networks.put(network, new State(kind, linkOf(own)));
        return network;
    }

    /** The same network with another address, as after a new answer of its router. */
    static void readdress(Network network, String own) {
        networks.put(network, new State(networks.get(network).kind(), linkOf(own)));
    }

    private static LinkProperties linkOf(String own) {
        LinkProperties link = new LinkProperties();
        if (own != null) {
            // Android has no public constructor for it.
            LinkAddress address = ReflectionHelpers.callConstructor(
                LinkAddress.class,
                ClassParameter.from(InetAddress.class, AddressRulesTest.ip(own)),
                ClassParameter.from(int.class, 24)
            );
            link.setLinkAddresses(List.of(address));
        }
        return link;
    }

    static void disconnect(Network network) {
        networks.remove(network);
        if (network.equals(active)) {
            active = null;
        }
    }

    static int callbacks() {
        return byDefault.size() + byRequest.size();
    }

    /** What Android says to who follows the default network. */
    static void tellDefault() {
        for (ConnectivityManager.NetworkCallback callback : List.copyOf(byDefault)) {
            callback.onLinkPropertiesChanged(active, networks.get(active).link());
        }
    }

    /** What Android says to who asked for a kind of network. */
    static void tellConnected(Network network) {
        for (ConnectivityManager.NetworkCallback callback : List.copyOf(byRequest.keySet())) {
            callback.onLinkPropertiesChanged(network, networks.get(network).link());
        }
    }

    static void tellLost(Network network) {
        for (ConnectivityManager.NetworkCallback callback : List.copyOf(byRequest.keySet())) {
            callback.onLost(network);
        }
    }

    @Implementation
    @Override
    protected Network getActiveNetwork() {
        return active;
    }

    @Implementation
    @Override
    protected Network[] getAllNetworks() {
        return networks.keySet().toArray(new Network[0]);
    }

    @Implementation
    @Override
    protected NetworkCapabilities getNetworkCapabilities(Network network) {
        State state = networks.get(network);
        return state == null ? null : state.kind();
    }

    @Implementation
    @Override
    protected LinkProperties getLinkProperties(Network network) {
        State state = networks.get(network);
        return state == null ? null : state.link();
    }

    @Implementation
    @Override
    protected void registerDefaultNetworkCallback(ConnectivityManager.NetworkCallback callback) {
        byDefault.add(callback);
    }

    @Implementation
    @Override
    protected void registerNetworkCallback(NetworkRequest request, ConnectivityManager.NetworkCallback callback) {
        byRequest.put(callback, request);
    }

    /** As Android does, it refuses what is not registered. */
    @Implementation
    @Override
    protected void unregisterNetworkCallback(ConnectivityManager.NetworkCallback callback) {
        if (!byDefault.remove(callback) && byRequest.remove(callback) == null) {
            throw new IllegalArgumentException("not registered");
        }
    }
}
