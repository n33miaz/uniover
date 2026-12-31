package br.uniover.app.tv.core;

import static android.net.NetworkCapabilities.TRANSPORT_WIFI;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;
import static org.robolectric.Shadows.shadowOf;

import android.net.Network;
import br.uniover.app.climate.ClimateLimits;
import br.uniover.app.climate.gree.GreeFamily;
import br.uniover.app.vacuum.VacuumLimits;
import br.uniover.app.vacuum.tuya.TuyaCloud;
import br.uniover.app.vacuum.tuya.TuyaFamily;
import br.uniover.app.vacuum.tuya.TuyaFamilyTest;
import java.io.File;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

/** The phone moves to a Wi-Fi with public addresses after the app approved the private one and before anything is sent. */
@RunWith(RobolectricTestRunner.class)
@Config(shadows = FakeConnectivity.class)
public class NetworkHandoverTest {

    private static final String MAC = "02:00:5E:10:20:30";
    private static final String TV = "0f8fad5b-d9cb-469f-a165-70867728950e";

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final InetAddress loopback = InetAddress.getLoopbackAddress();
    private AndroidNetwork network;
    private Network home;
    private Network outside;
    private boolean homeEnds;

    private interface Sender {
        void sendTo(int port) throws Exception;
    }

    private void startAtHome(boolean ends) {
        FakeConnectivity.reset();
        homeEnds = ends;
        outside = null;
        home = FakeConnectivity.active = FakeConnectivity.connect("192.168.40.23", TRANSPORT_WIFI);
        network = new AndroidNetwork(RuntimeEnvironment.getApplication());
    }

    private void handOver() {
        if (outside == null) {
            outside = FakeConnectivity.connect("203.0.113.5", TRANSPORT_WIFI);
            FakeConnectivity.active = outside;
            if (homeEnds) {
                FakeConnectivity.disconnect(home);
            }
        }
    }

    /** The real rule decides; what it approves goes to this computer. */
    private InetAddress approve(LocalNetwork now) {
        InetAddress all = AddressRules.broadcast(now);
        handOver();
        return all == null ? null : loopback;
    }

    private static boolean arrived(DatagramSocket device) throws Exception {
        device.setSoTimeout(300);
        try {
            device.receive(new DatagramPacket(new byte[2_048], 2_048));
            return true;
        } catch (SocketTimeoutException e) {
            return false;
        }
    }

    private void assertNothingOnTheSecondNetwork() {
        assertEquals("sockets on the second network", 0, shadowOf(outside).boundSocketCount());
    }

    /** While Android keeps the approved network, the packet goes there; when that one ended, nothing leaves. */
    private void staysOnTheApprovedNetwork(Sender sender) throws Exception {
        for (boolean ends : new boolean[] { false, true }) {
            startAtHome(ends);
            try (DatagramSocket device = new DatagramSocket(0, loopback)) {
                boolean refused = false;
                try {
                    sender.sendTo(device.getLocalPort());
                } catch (TvError e) {
                    refused = true;
                }
                assertNothingOnTheSecondNetwork();
                assertEquals("refused", ends, refused);
                assertEquals("arrived", !ends, arrived(device));
            }
        }
    }

    @Test
    public void aPcWakeStaysOnTheApprovedNetwork() throws Exception {
        staysOnTheApprovedNetwork(port ->
            new LocalWake(network, this::approve, new int[] { port }, LocalWake.GAP_MS, () -> 0).wake(MAC)
        );
    }

    @Test
    public void aGreeSearchStaysOnTheApprovedNetwork() throws Exception {
        ClimateLimits limits = new ClimateLimits();
        limits.searchMs = 100;
        staysOnTheApprovedNetwork(port -> {
            limits.greePort = port;
            new GreeFamily(network, this::approve, address -> true, limits).search((name, identity, address) -> true);
        });
    }

    @Test
    public void aTuyaSearchStaysOnTheApprovedNetwork() throws Exception {
        VacuumLimits limits = new VacuumLimits();
        limits.searchMs = 100;
        staysOnTheApprovedNetwork(port -> {
            // The question goes to the last port, which the device has here.
            limits.tuyaHeard = new int[] { TuyaFamilyTest.freePorts()[0], port };
            new TuyaFamily(network, this::approve, address -> true, () -> () -> {}, limits, new TuyaCloud(limits)).search(
                (name, identity, address) -> true
            );
        });
    }

    @Test
    public void aTvWakeStaysOnTheApprovedNetwork() throws Exception {
        for (boolean ends : new boolean[] { false, true }) {
            startAtHome(ends);
            List<String> packets = wakeATv();
            assertNothingOnTheSecondNetwork();
            assertEquals(
                ends ? List.of() : List.of("192.168.40.255", "255.255.255.255", "192.168.40.50"),
                packets.stream().distinct().toList()
            );
        }
    }

    /** Where the packets for a TV that never answers went. */
    private List<String> wakeATv() throws Exception {
        FakeFamily family = new FakeFamily() {
            @Override
            public Set<Feature> features() {
                return Set.of(Feature.KEY, Feature.WAKE);
            }
        };
        family.openError = new TvError(TvError.UNREACHABLE);
        PairedTvs tvs = new PairedTvs(new File(folder.newFolder(), "tvs"), new MemoryVault());
        tvs.put(new PairedTv(TV, "android", "Sala", "192.168.40.50", MAC, Map.of()));
        AtomicLong clock = new AtomicLong(1_000_000);
        List<String> packets = Collections.synchronizedList(new ArrayList<>());
        TvSessions sessions = new TvSessions(
            new TvFamilies(List.of(family)),
            tvs,
            network,
            address -> true,
            new TvLimits(),
            () -> clock.addAndGet(250),
            new TvSessions.Events() {
                @Override
                public void state(String id, TvStatus status) {}

                @Override
                public void pairing(String id, String phase, PairedTv tv, String error) {}
            }
        );
        sessions.wakeSockets = () -> {
            handOver();
            return new DatagramSocket() {
                @Override
                public void send(DatagramPacket packet) {
                    packets.add(packet.getAddress().getHostAddress());
                }
            };
        };
        try {
            assertThrows(ExecutionException.class, () -> sessions.wake(TV, true).get(10, TimeUnit.SECONDS));
        } finally {
            sessions.close();
        }
        return packets;
    }
}
