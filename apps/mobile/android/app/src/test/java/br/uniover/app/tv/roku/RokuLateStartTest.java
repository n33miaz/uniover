package br.uniover.app.tv.roku;

import static org.junit.Assert.assertEquals;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.QuietWake;
import br.uniover.app.tv.core.TvFamilies;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvSessions;
import br.uniover.app.tv.core.TvStatus;
import java.io.File;
import java.net.ConnectException;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** A Roku that takes long to start, with the limits of the app. Each look at the time moves it. */
public class RokuLateStartTest {

    private static final String TV = "tv";

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    @Test
    public void waitsForARokuThatOnlyAnswersAfterFortySeconds() throws Exception {
        AtomicLong now = new AtomicLong(1_000_000);
        long answersAt = now.get() + 40_000;
        LocalNetwork home = new LocalNetwork(InetAddress.getByName("192.168.40.23"), 24, List.of());
        NetworkAccess network = new NetworkAccess() {
            @Override
            public LocalNetwork current() {
                return home;
            }

            @Override
            public NetworkAccess snapshot() {
                return this;
            }

            @Override
            public void bind(Socket socket) throws ConnectException {
                if (now.get() < answersAt) {
                    throw new ConnectException("Connection refused");
                }
            }

            @Override
            public void bind(DatagramSocket socket) {}
        };
        TvSessions.Events nobody = new TvSessions.Events() {
            @Override
            public void state(String id, TvStatus status) {}

            @Override
            public void pairing(String id, String phase, PairedTv tv, String error) {}
        };
        PairedTvs tvs = new PairedTvs(new File(folder.getRoot(), "tvs"), new MemoryVault());
        String here = InetAddress.getLoopbackAddress().getHostAddress();
        Map<String, String> data = Map.of(PairedTv.CERTIFICATE, FakeRoku.SERIAL);
        tvs.put(new PairedTv(TV, "roku", "Sala", here, "02:00:5E:10:20:30", data));
        TvLimits limits = new TvLimits();
        FakeRoku roku = new FakeRoku();
        roku.info(FakeRoku.SERIAL, "<is-tv>true</is-tv><power-mode>PowerOn</power-mode>");
        RokuFamily family = new RokuFamily(
            new Dialer(network, InetAddress::isLoopbackAddress),
            limits,
            new RokuOptions(roku.port(), 2_000, 5_000, 16 * 1024, 100, 5),
            () -> {}
        );
        try (
            TvSessions sessions = new TvSessions(
                new TvFamilies(List.of(family)),
                tvs,
                network,
                InetAddress::isLoopbackAddress,
                limits,
                () -> now.addAndGet(100),
                nobody
            )
        ) {
            QuietWake.on(sessions);
            assertEquals("on", sessions.wake(TV, true).get(20, TimeUnit.SECONDS).turnOn);
        } finally {
            roku.close();
        }
    }
}
