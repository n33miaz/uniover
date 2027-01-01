package br.uniover.app.tv.samsung;

import android.os.SystemClock;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedPower;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvFamilies;
import br.uniover.app.tv.core.TvFamily;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvPairing;
import br.uniover.app.tv.core.TvState;
import java.io.File;
import java.io.IOException;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/** A fake TV that is already in the list of the app, and whose HTTP side may fail for a while. */
public final class SamsungBench implements AutoCloseable {

    public static final String ID = "tv";
    static final InetAddress HERE = InetAddress.getLoopbackAddress();

    static final TvLink.Listener NOBODY = new TvLink.Listener() {
        @Override
        public void onState(TvState state) {}

        @Override
        public void onClosed(TvError why) {}
    };

    /** How many of the next HTTP connections end without an answer. */
    public final AtomicInteger drops = new AtomicInteger();
    public final AtomicInteger dropped = new AtomicInteger();
    /** Runs at each HTTP connection, before its answer. */
    public volatile Runnable whenAsked = () -> {};
    /** How far the date is ahead of the uptime of the test. */
    volatile long dateAhead;

    final TvLimits limits = new TvLimits();
    final SamsungOptions options = new SamsungOptions();
    final FakeSamsungTv tv;
    final PairedTvs tvs;
    SamsungFamily family;
    private final File folder;
    final MemoryVault vault = new MemoryVault();
    private final NetworkAccess network = new NetworkAccess() {
        @Override
        public LocalNetwork current() {
            return new LocalNetwork(HERE, 24, List.of());
        }

        @Override
        public void bind(Socket socket) {}

        @Override
        public void bind(DatagramSocket socket) {}
    };

    public SamsungBench(File folder) throws Exception {
        this.folder = folder;
        ServerSocket rest = new ServerSocket(0, 50, HERE) {
            @Override
            public Socket accept() throws IOException {
                while (true) {
                    Socket socket = super.accept();
                    whenAsked.run();
                    if (drops.getAndUpdate(left -> Math.max(0, left - 1)) == 0) {
                        return socket;
                    }
                    dropped.incrementAndGet();
                    socket.close();
                }
            }
        };
        tv = new FakeSamsungTv(FakeSamsungTv.keys(new File(folder, "keys")), rest);
        tv.ports(options);
        options.powerPollMs = 1;
        options.date = () -> SystemClock.elapsedRealtime() + dateAhead;
        tvs = new PairedTvs(new File(folder, "tvs"), vault);
        restart();
        tvs.put(pair());
    }

    /** Only what is on disk goes from one start of the app to the next. */
    public void restart() {
        Dialer dialer = new Dialer(network, InetAddress::isLoopbackAddress);
        family = new SamsungFamily(folder, vault, dialer, network, limits, options, tvs);
    }

    PairedTv pair() throws Exception {
        try (TvPairing pairing = family.pair(HERE)) {
            PairedTv accepted = pairing.finish(null);
            opening();
            return new PairedTv(ID, "samsung", accepted.name(), accepted.address(), accepted.mac(), accepted.data());
        }
    }

    TvLink open() throws TvError {
        return family.open(tvs.get(ID), NOBODY);
    }

    /** What an opening ends with: {@code open} or the code of the error. */
    String result() {
        try {
            open().close();
            return "open";
        } catch (TvError e) {
            return e.code;
        }
    }

    /** The request of the next opening of the channel, or {@code null} without one. */
    String opening() throws InterruptedException {
        return tv.openings.poll(5, TimeUnit.SECONDS);
    }

    /** How many times the channel was opened since the TV was paired. */
    public int openings() {
        return tv.openings.size();
    }

    public TvFamily family() {
        return family;
    }

    public PairedTvs tvs() {
        return tvs;
    }

    public PairedPower power() {
        return new PairedPower(new TvFamilies(List.of(family)), tvs, network);
    }

    /** The TV is on, takes the connection and does not say whether it knows the phone. */
    public void silence() {
        answers(FakeSamsungTv.Allow.SILENCE);
        limits.connectMs = 100;
        options.acceptMs = 100;
    }

    void answers(FakeSamsungTv.Allow allow) {
        tv.knownToken = null;
        tv.allow = allow;
    }

    /** The TV knows the token. */
    public void accepts() {
        limits.connectMs = 5_000;
        tv.knownToken = FakeSamsungTv.TOKEN;
    }

    @Override
    public void close() throws Exception {
        tv.close();
    }
}
