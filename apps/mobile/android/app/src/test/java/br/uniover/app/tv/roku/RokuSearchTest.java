package br.uniover.app.tv.roku;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvSearch;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.ArrayList;
import java.util.List;
import org.junit.Test;

/** What answers on the port becomes a TV of the list only after it says that it is a Roku. */
public class RokuSearchTest {

    private static List<String> searched(FakeRoku roku) {
        List<String> found = new ArrayList<>();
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
        RokuFamily family = new RokuFamily(
            new Dialer(network, InetAddress::isLoopbackAddress),
            new TvLimits(),
            new RokuOptions(roku.port(), 2_000, 5_000, 16 * 1024),
            () -> {
                throw new AssertionError("a search explains nothing");
            }
        );
        TvSearch search = new TvSearch() {
            @Override
            public boolean stopped() {
                return false;
            }

            @Override
            public void found(String name, InetAddress address) {
                assertEquals(InetAddress.getLoopbackAddress(), address);
                found.add(name);
            }
        };
        family.named(search).found(null, InetAddress.getLoopbackAddress());
        return found;
    }

    @Test
    public void listsARokuByTheNameItHas() throws Exception {
        try (FakeRoku roku = new FakeRoku()) {
            assertEquals(List.of("Sala de Teste"), searched(roku));
        }
    }

    @Test
    public void listsARokuThatRefusesTheNetwork() throws Exception {
        try (FakeRoku roku = new FakeRoku()) {
            roku.status("/query/device-info", "403 Forbidden");
            List<String> found = searched(roku);
            assertEquals(1, found.size());
            assertNull(found.get(0));
        }
    }

    @Test
    public void leavesOutAnotherServiceOnThePort() throws Exception {
        try (FakeRoku roku = new FakeRoku()) {
            roku.xml("/query/device-info", "<html/>");
            assertEquals(List.of(), searched(roku));
        }
    }
}
