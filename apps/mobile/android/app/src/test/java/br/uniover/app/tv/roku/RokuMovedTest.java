package br.uniover.app.tv.roku;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvLimits;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.List;
import java.util.Map;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/** A Roku that the list has at an address where nobody answers. The serial number is what tells it from another one. */
public class RokuMovedTest {

    private static final InetAddress HERE = InetAddress.getLoopbackAddress();
    /** The rule of these tests refuses it, so a connection to it ends as one that nobody answered. */
    private static final String OLD = "127.0.0.9";

    private FakeRoku roku;
    private RokuFamily family;

    @Before
    public void setUp() throws Exception {
        roku = new FakeRoku();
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
        family = new RokuFamily(
            new Dialer(network, HERE::equals),
            new TvLimits(),
            new RokuOptions(roku.port(), 2_000, 5_000, 16 * 1024),
            () -> {
                throw new AssertionError("a search explains nothing");
            }
        );
    }

    @After
    public void tearDown() throws Exception {
        roku.close();
    }

    private static PairedTv paired(String address) {
        return new PairedTv("tv", "roku", "Sala", address, null, Map.of(PairedTv.CERTIFICATE, FakeRoku.SERIAL));
    }

    @Test
    public void theSameSerialIsTheProof() {
        assertTrue(family.proves(paired(OLD), HERE));
        assertEquals(List.of("GET /query/device-info"), roku.requests);
        assertFalse(family.proves(paired(OLD).without(PairedTv.CERTIFICATE), HERE));
    }

    @Test
    public void anotherRokuIsNotTakenForIt() {
        roku.info("X000000TEST2", "");
        assertFalse(family.proves(paired(OLD), HERE));
    }

    @Test
    public void aRokuThatDoesNotSayItsSerialProvesNothing() {
        roku.status("/query/device-info", "403 Forbidden");
        assertFalse(family.proves(paired(OLD), HERE));
        roku.xml("/query/device-info", "<html/>");
        assertFalse(family.proves(paired(OLD), HERE));
    }

    @Test
    public void aRokuWhoseAddressWentToAnotherOneMoved() throws Exception {
        roku.info("X000000TEST2", "");
        assertTrue(family.mayHaveMoved(paired(HERE.getHostAddress())));
        assertTrue(family.isAnotherAt(paired(HERE.getHostAddress()), TimeLeft.NO_LIMIT));
    }

    @Test
    public void aRokuThatOnlyNeedsANewPairingIsNotAnother() throws Exception {
        PairedTv here = paired(HERE.getHostAddress());
        assertFalse(family.isAnotherAt(here, TimeLeft.NO_LIMIT));
        assertFalse("nobody answers", family.isAnotherAt(paired(OLD), TimeLeft.NO_LIMIT));
        assertFalse("no serial to compare", family.mayHaveMoved(here.without(PairedTv.CERTIFICATE)));
    }

    @Test
    public void aRokuThatAnswersOrRefusesWhereItWasDidNotMove() throws Exception {
        assertTrue(family.mayHaveMoved(paired(OLD)));
        assertFalse(family.mayHaveMoved(paired(HERE.getHostAddress())));
        roku.close();
        assertFalse(family.mayHaveMoved(paired(HERE.getHostAddress())));
    }
}
