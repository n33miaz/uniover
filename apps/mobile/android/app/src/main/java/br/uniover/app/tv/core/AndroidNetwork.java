package br.uniover.app.tv.core;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.RouteInfo;
import java.io.IOException;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.Socket;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

/**
 * The Wi-Fi or cable network the phone is on, even when Android uses mobile data for the internet because that network has
 * none. When there are two, the default one of Android comes first.
 */
public final class AndroidNetwork implements NetworkAccess {

    /** With a VPN over the app there is no local network, even when the VPN would let it through. */
    static final boolean UNDER_VPN = false;

    private final ConnectivityManager manager;
    private final boolean underVpn;

    /** The network of Android and what the app needs to know about it, read together. */
    private record Home(ConnectivityManager manager, Network network, LocalNetwork current) implements NetworkAccess {
        @Override
        public NetworkAccess snapshot() {
            return this;
        }

        @Override
        public void bind(Socket socket) throws IOException {
            network.bindSocket(socket);
            refuseChanged();
        }

        @Override
        public void bind(DatagramSocket socket) throws IOException {
            network.bindSocket(socket);
            refuseChanged();
        }

        /** Android may give other addresses to the same network. */
        private void refuseChanged() throws IOException {
            LinkProperties link = manager.getLinkProperties(network);
            if (link == null || !current.equals(localOf(link))) {
                throw new IOException("network changed");
            }
        }
    }

    public AndroidNetwork(Context context) {
        this(context, UNDER_VPN);
    }

    AndroidNetwork(Context context, boolean underVpn) {
        manager = context.getSystemService(ConnectivityManager.class);
        this.underVpn = underVpn;
    }

    @Override
    public LocalNetwork current() {
        return local(null);
    }

    @Override
    public NetworkAccess snapshot() {
        return home(null);
    }

    private LocalNetwork local(Network gone) {
        Home home = home(gone);
        return home == null ? null : home.current();
    }

    /** {@code gone}: a network Android may still list although it already said that it ended. */
    @SuppressWarnings("deprecation") // The replacement answers later, and a timer asks as soon as the app starts.
    private Home home(Network gone) {
        Network active = manager.getActiveNetwork();
        NetworkCapabilities kind = active == null ? null : manager.getNetworkCapabilities(active);
        if (!underVpn && kind != null && kind.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
            return null;
        }
        Home home = homeOn(active, gone);
        if (home != null) {
            return home;
        }
        for (Network other : manager.getAllNetworks()) {
            home = homeOn(other, gone);
            if (home != null) {
                return home;
            }
        }
        return null;
    }

    /** {@code null} when {@code network} is not Wi-Fi or cable, or has no IPv4 address. */
    private Home homeOn(Network network, Network gone) {
        if (network == null || network.equals(gone)) {
            return null;
        }
        NetworkCapabilities kind = manager.getNetworkCapabilities(network);
        LinkProperties link = manager.getLinkProperties(network);
        if (
            kind == null ||
            link == null ||
            kind.hasTransport(NetworkCapabilities.TRANSPORT_VPN) ||
            !(kind.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || kind.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))
        ) {
            return null;
        }
        LocalNetwork local = localOf(link);
        return local == null ? null : new Home(manager, network, local);
    }

    /** {@code null} without an IPv4 address. */
    public static LocalNetwork localOf(LinkProperties link) {
        List<InetAddress> gateways = new ArrayList<>();
        for (RouteInfo route : link.getRoutes()) {
            if (route.getGateway() instanceof Inet4Address gateway && !gateway.isAnyLocalAddress()) {
                gateways.add(gateway);
            }
        }
        for (LinkAddress own : link.getLinkAddresses()) {
            if (own.getAddress() instanceof Inet4Address) {
                return new LocalNetwork(own.getAddress(), own.getPrefixLength(), gateways);
            }
        }
        return null;
    }

    @Override
    public void bind(Socket socket) throws IOException {
        connected().bindSocket(socket);
    }

    @Override
    public void bind(DatagramSocket socket) throws IOException {
        connected().bindSocket(socket);
    }

    private Network connected() throws IOException {
        Home home = home(null);
        if (home == null) {
            throw new IOException("no network");
        }
        return home.network();
    }

    /**
     * Calls {@code changed} when the phone moves to another network, loses it or gets it back, not for what is already there.
     * Each page has its own watch, because a new page may start before the old one ends.
     */
    Watch watch(Runnable changed) {
        return new Watch(changed);
    }

    final class Watch {

        private final Runnable changed;
        private LocalNetwork last = current();
        private volatile boolean stopped;
        /** The default network tells when a VPN starts or ends. */
        private final ConnectivityManager.NetworkCallback byDefault = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onLinkPropertiesChanged(Network network, LinkProperties properties) {
                compare(null);
            }

            @Override
            public void onLost(Network network) {
                compare(null);
            }
        };
        /** Wi-Fi and cable, which come and go without a word to the default network when that is mobile data. */
        private final ConnectivityManager.NetworkCallback byKind = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onLinkPropertiesChanged(Network network, LinkProperties properties) {
                compare(null);
            }

            @Override
            public void onLost(Network network) {
                compare(network);
            }
        };

        private Watch(Runnable changed) {
            this.changed = changed;
            manager.registerDefaultNetworkCallback(byDefault);
            manager.registerNetworkCallback(
                new NetworkRequest.Builder()
                    .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                    .addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET)
                    .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                    .build(),
                byKind
            );
        }

        private synchronized void compare(Network gone) {
            LocalNetwork now = local(gone);
            if (!stopped && !Objects.equals(now, last)) {
                last = now;
                changed.run();
            }
        }

        void stop() {
            if (!stopped) {
                stopped = true;
                manager.unregisterNetworkCallback(byDefault);
                manager.unregisterNetworkCallback(byKind);
            }
        }
    }
}
