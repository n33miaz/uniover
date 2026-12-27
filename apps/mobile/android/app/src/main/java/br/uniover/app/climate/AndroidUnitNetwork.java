package br.uniover.app.climate;

import android.annotation.TargetApi;
import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.wifi.WifiNetworkSpecifier;
import android.os.Build;
import android.os.PatternMatcher;
import br.uniover.app.tv.core.AndroidNetwork;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.TvError;
import java.io.IOException;
import java.net.DatagramSocket;
import java.net.Socket;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/** Asks Android for the network of a unit. Android shows the ones it sees, and the person chooses. Only this app uses it. */
final class AndroidUnitNetwork implements UnitNetwork {

    /** The last digits of the hardware address of the unit. Some have one more character. */
    private static final String NAME = "[0-9a-zA-Z]{8,9}";
    /** The one of the manual, the same in every unit. */
    private static final String PASSWORD = "12345678";

    private record Joined(Network network, LocalNetwork local) {}

    private record Ask(ConnectivityManager.NetworkCallback callback, CompletableFuture<Joined> answer) {}

    private final ConnectivityManager manager;
    private final int sdk;
    private volatile Ask ask;

    AndroidUnitNetwork(Context context) {
        this(context, Build.VERSION.SDK_INT);
    }

    AndroidUnitNetwork(Context context, int sdk) {
        manager = context.getSystemService(ConnectivityManager.class);
        this.sdk = sdk;
    }

    static boolean isOffered() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q;
    }

    @Override
    public void join(long waitMs) throws TvError {
        if (sdk < Build.VERSION_CODES.Q) {
            throw new TvError(ClimateCodes.JOIN_BY_HAND);
        }
        CompletableFuture<Joined> answer = new CompletableFuture<>();
        try {
            // Together, so that a release never comes between the two and leaves a request behind.
            synchronized (this) {
                ask = new Ask(callback(answer), answer);
                manager.requestNetwork(request(), ask.callback());
            }
            answer.get(waitMs, TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            throw new TvError(ClimateCodes.JOIN_REFUSED);
        } catch (ExecutionException e) {
            throw (TvError) e.getCause();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new TvError(TvError.CANCELLED);
        } catch (RuntimeException e) {
            throw new TvError(TvError.FAILED);
        }
    }

    @TargetApi(Build.VERSION_CODES.Q)
    private static NetworkRequest request() {
        return new NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .setNetworkSpecifier(
                new WifiNetworkSpecifier.Builder()
                    .setSsidPattern(new PatternMatcher(NAME, PatternMatcher.PATTERN_ADVANCED_GLOB))
                    .setWpa2Passphrase(PASSWORD)
                    .build()
            )
            .build();
    }

    private static ConnectivityManager.NetworkCallback callback(CompletableFuture<Joined> answer) {
        return new ConnectivityManager.NetworkCallback() {
            @Override
            public void onLinkPropertiesChanged(Network network, LinkProperties link) {
                LocalNetwork local = AndroidNetwork.localOf(link);
                if (local != null && !local.gateways().isEmpty()) {
                    answer.complete(new Joined(network, local));
                }
            }

            @Override
            public void onUnavailable() {
                answer.completeExceptionally(new TvError(ClimateCodes.JOIN_REFUSED));
            }
        };
    }

    @Override
    public synchronized void release() {
        Ask last = ask;
        ask = null;
        if (last == null) {
            return;
        }
        try {
            manager.unregisterNetworkCallback(last.callback());
        } catch (IllegalArgumentException e) {
            // Android had not taken the request, or already ended it.
        }
        last.answer().completeExceptionally(new TvError(TvError.CANCELLED));
    }

    private Joined joined() {
        Ask now = ask;
        return now == null || !now.answer().isDone() || now.answer().isCompletedExceptionally() ? null : now.answer().join();
    }

    @Override
    public LocalNetwork current() {
        Joined now = joined();
        return now == null ? null : now.local();
    }

    private Network network() throws IOException {
        Joined now = joined();
        if (now == null) {
            throw new IOException("no network");
        }
        return now.network();
    }

    @Override
    public void bind(Socket socket) throws IOException {
        network().bindSocket(socket);
    }

    @Override
    public void bind(DatagramSocket socket) throws IOException {
        network().bindSocket(socket);
    }
}
