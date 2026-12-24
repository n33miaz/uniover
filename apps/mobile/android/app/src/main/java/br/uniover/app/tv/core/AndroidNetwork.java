package br.uniover.app.tv.core;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.RouteInfo;
import java.io.IOException;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.Socket;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

/** The network Android uses now, when it is Wi-Fi or cable and no VPN is over it. */
final class AndroidNetwork implements NetworkAccess {

    private final ConnectivityManager manager;
    private ConnectivityManager.NetworkCallback watching;
    private LocalNetwork last;

    AndroidNetwork(Context context) {
        manager = context.getSystemService(ConnectivityManager.class);
    }

    @Override
    public LocalNetwork current() {
        Network network = manager.getActiveNetwork();
        NetworkCapabilities kind = network == null ? null : manager.getNetworkCapabilities(network);
        LinkProperties link = network == null ? null : manager.getLinkProperties(network);
        if (
            kind == null ||
            link == null ||
            kind.hasTransport(NetworkCapabilities.TRANSPORT_VPN) ||
            !(kind.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || kind.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))
        ) {
            return null;
        }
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
        active().bindSocket(socket);
    }

    @Override
    public void bind(DatagramSocket socket) throws IOException {
        active().bindSocket(socket);
    }

    private Network active() throws IOException {
        Network network = manager.getActiveNetwork();
        if (network == null) {
            throw new IOException("no network");
        }
        return network;
    }

    /** Calls {@code changed} when the phone moves to another network or loses it, not for what is already there. */
    void watch(Runnable changed) {
        last = current();
        watching = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onLinkPropertiesChanged(Network network, LinkProperties properties) {
                compare(changed);
            }

            @Override
            public void onLost(Network network) {
                compare(changed);
            }
        };
        manager.registerDefaultNetworkCallback(watching);
    }

    private synchronized void compare(Runnable changed) {
        LocalNetwork now = current();
        if (!Objects.equals(now, last)) {
            last = now;
            changed.run();
        }
    }

    void stop() {
        if (watching != null) {
            manager.unregisterNetworkCallback(watching);
            watching = null;
        }
    }
}
