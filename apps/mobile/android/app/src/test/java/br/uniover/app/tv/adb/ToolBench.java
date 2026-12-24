package br.uniover.app.tv.adb;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvQuestion;
import java.io.File;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;

/** A paired TV that already accepted this phone, on loopback, which only the rule injected here accepts. */
final class ToolBench implements AutoCloseable {

    final AtomicLong now = new AtomicLong(1_000_000);
    final TvLimits limits = new TvLimits();
    final FakeAdbd adbd = new FakeAdbd();
    final PairedTvs tvs;
    final AdbTvs adb;
    final File folder;

    ToolBench(File folder) throws Exception {
        this.folder = folder;
        limits.cleanupSettleMs = 0;
        limits.launcherStartMs = 0;
        tvs = new PairedTvs(new File(folder, "tvs"), new MemoryVault());
        tvs.put(new PairedTv("tv", "android", "Sala", "127.0.0.1", null, Map.of()));
        NetworkAccess network = new NetworkAccess() {
            @Override
            public LocalNetwork current() {
                return null;
            }

            @Override
            public void bind(Socket socket) {}

            @Override
            public void bind(DatagramSocket socket) {}
        };
        adb = adbd.client(new Dialer(network, InetAddress::isLoopbackAddress), tvs, limits, now::get);
        adb.ask(tv(), new TvQuestion(() -> {}), () -> true);
        adbd.commands.clear();
    }

    PairedTv tv() throws TvError {
        return tvs.get("tv");
    }

    @Override
    public void close() throws Exception {
        adbd.close();
    }
}
