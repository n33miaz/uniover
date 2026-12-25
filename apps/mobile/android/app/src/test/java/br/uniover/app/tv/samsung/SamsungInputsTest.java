package br.uniover.app.tv.samsung;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.Feature;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvFamilies;
import br.uniover.app.tv.core.TvInput;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvPairing;
import br.uniover.app.tv.core.TvSessions;
import br.uniover.app.tv.core.TvState;
import br.uniover.app.tv.core.TvStatus;
import java.io.File;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.List;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import org.junit.After;
import org.junit.Before;
import org.junit.BeforeClass;
import org.junit.ClassRule;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.ConscryptMode;

/** The inputs of a Samsung TV, by the sessions of the app. The answers have the published format; none is of a real TV. */
@RunWith(RobolectricTestRunner.class)
@ConscryptMode(ConscryptMode.Mode.OFF)
public class SamsungInputsTest {

    private static final String LIST = "get.extsources";
    private static final String CHANGE = "launch.extsource";
    private static final String TV = "tv";

    @ClassRule
    public static final TemporaryFolder keys = new TemporaryFolder();

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private static File ownKeys;
    private static File otherKeys;

    private final TvLimits limits = new TvLimits();
    private final SamsungOptions options = new SamsungOptions();
    private final MemoryVault vault = new MemoryVault();
    private final NetworkAccess network = new NetworkAccess() {
        @Override
        public LocalNetwork current() {
            return new LocalNetwork(InetAddress.getLoopbackAddress(), 24, List.of());
        }

        @Override
        public void bind(Socket socket) {}

        @Override
        public void bind(DatagramSocket socket) {}
    };
    private FakeSamsungTv tv;
    private PairedTvs tvs;
    private SamsungFamily family;
    private TvSessions sessions;

    @BeforeClass
    public static void makeCertificates() throws Exception {
        ownKeys = FakeSamsungTv.keys(new File(keys.getRoot(), "own"));
        otherKeys = FakeSamsungTv.keys(new File(keys.getRoot(), "other"));
    }

    @Before
    public void setUp() throws Exception {
        tv = new FakeSamsungTv(ownKeys);
        tv.ports(options);
        options.inputs = true;
        options.inputsPollMs = 20;
        startApp();
        tvs.put(pair());
    }

    @After
    public void tearDown() throws Exception {
        sessions.close();
        tv.close();
    }

    /** Only what is on disk goes from one start to the next. */
    private void startApp() {
        if (sessions != null) {
            sessions.close();
        }
        tvs = new PairedTvs(new File(folder.getRoot(), "tvs"), vault);
        Dialer dialer = new Dialer(network, InetAddress::isLoopbackAddress);
        family = new SamsungFamily(folder.getRoot(), vault, dialer, network, limits, options, tvs);
        sessions = new TvSessions(
            new TvFamilies(List.of(family)),
            tvs,
            network,
            InetAddress::isLoopbackAddress,
            limits,
            () -> System.nanoTime() / 1_000_000,
            new TvSessions.Events() {
                @Override
                public void state(String id, TvStatus status) {}

                @Override
                public void pairing(String id, String phase, PairedTv tv, String error) {}
            }
        );
    }

    /** What a pairing leaves in the list: only what the TV gave now. */
    private PairedTv pair() throws Exception {
        try (TvPairing pairing = family.pair(InetAddress.getLoopbackAddress())) {
            PairedTv accepted = pairing.finish(null);
            next(tv.openings);
            return new PairedTv(TV, "samsung", accepted.name(), accepted.address(), accepted.mac(), accepted.data());
        }
    }

    private static <T> T next(BlockingQueue<T> queue) throws Exception {
        T value = queue.poll(5, TimeUnit.SECONDS);
        assertNotNull("nothing arrived", value);
        return value;
    }

    private static void until(BooleanSupplier done) throws Exception {
        for (int i = 0; i < 500 && !done.getAsBoolean(); i++) {
            Thread.sleep(10);
        }
        assertTrue(done.getAsBoolean());
    }

    private static <T> T ok(CompletableFuture<T> answer) throws Exception {
        return answer.get(5, TimeUnit.SECONDS);
    }

    private static String code(CompletableFuture<?> answer) throws Exception {
        try {
            answer.get(5, TimeUnit.SECONDS);
            return "ok";
        } catch (ExecutionException e) {
            return ((TvError) e.getCause()).code;
        }
    }

    private void open() throws Exception {
        assertTrue(ok(sessions.wake(TV, false)).reachable);
        next(tv.openings);
    }

    private boolean offered() {
        return family.features().contains(Feature.INPUTS);
    }

    /** Opens the session and waits until the TV listed its inputs. */
    private void openListed() throws Exception {
        open();
        until(this::offered);
        tv.inputsOpenings.clear();
        tv.inputsRequests.clear();
    }

    private String stored() {
        try {
            return tvs.get(TV).data().get(SamsungInputs.MARK);
        } catch (TvError e) {
            throw new IllegalStateException(e);
        }
    }

    /** The session of the remote is the first one, and it still takes keys. */
    private void assertRemoteUntouched() throws Exception {
        assertEquals("ok", code(sessions.key(TV, "OK", TvLink.Direction.SHORT, 1_500)));
        assertTrue(next(tv.received).contains("KEY_ENTER"));
        assertTrue("the remote was opened again", tv.openings.isEmpty());
    }

    private void closeSession() throws Exception {
        sessions.networkChanged();
        until(() -> {
            try {
                return !sessions.list().get(0).status().reachable;
            } catch (TvError e) {
                return false;
            }
        });
    }

    private void assertNothingOpened() throws Exception {
        assertNull(tv.inputsOpenings.poll(300, TimeUnit.MILLISECONDS));
    }

    // --- the list -----------------------------------------------------------------------------------

    @Test
    public void listsTheInputsOnceTheRemoteWasAccepted() throws Exception {
        assertFalse(offered());
        assertTrue(tv.inputsOpenings.isEmpty());
        open();
        until(this::offered);
        assertTrue(
            next(tv.inputsOpenings).matches(
                "GET /api/v2/channels/com\\.samsung\\.tv\\.mobilebff\\?name=[^&]+&token=" + FakeSamsungTv.TOKEN + " HTTP/1\\.1"
            )
        );
        assertEquals(LIST, next(tv.inputsRequests));
        assertNothingOpened();
        TvInput.Listed listed = ok(sessions.inputs(TV));
        assertEquals(
            List.of(
                new TvInput("TV", "antenna", null, "TV"),
                new TvInput("HDMI1", "hdmi", 1, "Console"),
                new TvInput("HDMI3", "hdmi", 3, "Player")
            ),
            listed.inputs()
        );
        assertEquals("HDMI3", listed.current());
        assertEquals(LIST, next(tv.inputsRequests));
        assertTrue(tv.inputsRequests.isEmpty());
        assertRemoteUntouched();
        // The page asks what the family does only when it starts, before any session.
        startApp();
        assertTrue(offered());
    }

    @Test
    public void theIdIsTheConnector() throws Exception {
        tv.sources = new String[][] {
            { "s/source.layer.hdmi@HDMI2/7", "x".repeat(70) },
            { "s/source.layer.hdmi@HDMI2", "Again" },
            { "s/source.layer.av@AV", " " },
            { "s/source.layer.other@USB-C", "Notebook" },
            { "s/source.layer.other@a b", "Odd" },
            { "s/source.layer.other@", "None" },
        };
        tv.source = "s/source.layer.hdmi@HDMI2";
        openListed();
        TvInput.Listed listed = ok(sessions.inputs(TV));
        assertEquals(
            List.of(
                new TvInput("HDMI2", "hdmi", 2, "x".repeat(60)),
                new TvInput("AV", "av", null, null),
                new TvInput("USB-C", "other", null, "Notebook")
            ),
            listed.inputs()
        );
        assertEquals("HDMI2", listed.current());
        assertEquals("ok", code(sessions.selectInput(TV, "HDMI2")));
        until(() -> tv.inputsRequests.contains(CHANGE + " s/source.layer.hdmi@HDMI2/7"));
    }

    @Test
    public void anEmptyListOrAnotherShapeChangesNothing() throws Exception {
        for (String answer : List.of("[]", "{\"status\":\"error\"}", "\"text\"", "7", "[1,null,{},{\"sourceId\":3},[]]")) {
            tv.sourcesAnswer = answer;
            open();
            next(tv.inputsRequests);
            assertEquals(answer, new TvInput.Listed(List.of(), null), ok(sessions.inputs(TV)));
            assertFalse(answer, offered());
            assertNull(answer, stored());
            assertRemoteUntouched();
            closeSession();
            tv.inputsRequests.clear();
        }
    }

    @Test
    public void aTvThatStopsListingIsNotOfferedAnyMore() throws Exception {
        openListed();
        closeSession();
        tv.sourcesAnswer = "[]";
        open();
        until(() -> !offered());
        assertNull(stored());
    }

    @Test
    public void allThePairedTvsMustListForTheFamilyToOfferIt() throws Exception {
        openListed();
        PairedTv first = tvs.get(TV);
        tvs.put(new PairedTv("b", "samsung", null, first.address(), null, first.without(SamsungInputs.MARK).data()));
        assertFalse(offered());
        tvs.remove("b");
        tvs.put(new PairedTv("c", "roku", null, first.address(), null, Map.of()));
        assertTrue(offered());
    }

    // --- no question on the screen --------------------------------------------------------------------

    @Test
    public void aRefusalOrAQuestionIsRememberedUntilANewPairing() throws Exception {
        options.inputsAcceptMs = 300;
        for (FakeSamsungTv.Allow answer : List.of(
            FakeSamsungTv.Allow.REFUSE,
            FakeSamsungTv.Allow.GIVE_UP,
            FakeSamsungTv.Allow.SILENCE
        )) {
            tv.inputsAllow = answer;
            open();
            next(tv.inputsOpenings);
            until(() -> SamsungInputs.REFUSED.equals(stored()));
            assertFalse(answer.name(), offered());
            assertTrue(answer.name(), tv.inputsRequests.isEmpty());
            assertRemoteUntouched();
            assertEquals(TvError.UNSUPPORTED, code(sessions.inputs(TV)));
            closeSession();

            startApp();
            tv.inputsAllow = FakeSamsungTv.Allow.ACCEPT;
            open();
            assertNothingOpened();
            assertEquals(TvError.UNSUPPORTED, code(sessions.inputs(TV)));
            assertRemoteUntouched();
            closeSession();

            tvs.put(pair());
            openListed();
            closeSession();
        }
    }

    @Test
    public void silenceIsRememberedUntilTheNextStart() throws Exception {
        options.inputsListMs = 300;
        tv.sourcesAnswer = null;
        open();
        next(tv.inputsRequests);
        assertEquals(TvError.UNSUPPORTED, code(sessions.inputs(TV)));
        assertRemoteUntouched();
        assertNull(stored());
        tv.sourcesAnswer = FakeSamsungTv.SOURCES;
        closeSession();
        tv.inputsOpenings.clear();
        open();
        assertNothingOpened();
        startApp();
        openListed();
    }

    @Test
    public void aTvInStandbyIsNotTakenForAQuestion() throws Exception {
        options.inputsAcceptMs = 300;
        tv.power = "standby";
        tv.inputsAllow = FakeSamsungTv.Allow.SILENCE;
        open();
        assertEquals(TvError.UNSUPPORTED, code(sessions.inputs(TV)));
        assertNull(stored());
        assertEquals(1, tv.inputsOpenings.size());
    }

    @Test
    public void theEndOfTheSessionEndsTheReadingAndStoresNothing() throws Exception {
        tv.inputsAllow = FakeSamsungTv.Allow.SILENCE;
        options.inputsAcceptMs = 60_000;
        open();
        next(tv.inputsOpenings);
        CompletableFuture<TvInput.Listed> waiting = sessions.inputs(TV);
        closeSession();
        assertEquals(TvError.UNREACHABLE, code(waiting));
        assertNull(stored());
        assertNothingOpened();
    }

    @Test
    public void aSessionThatIsNotKeptReadsNothing() throws Exception {
        TvLink.Listener nobody = new TvLink.Listener() {
            @Override
            public void onState(TvState state) {}

            @Override
            public void onClosed(TvError why) {}
        };
        try (TvLink link = family.open(tvs.get(TV), nobody)) {
            assertNothingOpened();
            // Another device at the same address, after the remote was accepted.
            try (FakeSamsungTv other = new FakeSamsungTv(otherKeys)) {
                other.ports(options);
                link.kept();
                assertNull(other.inputsOpenings.poll(500, TimeUnit.MILLISECONDS));
                assertTrue(other.openings.isEmpty());
            }
            assertTrue(link.isOpen());
            assertNull(stored());
        }
    }

    @Test
    public void offOpensSendsShowsAndStoresNothing() throws Exception {
        assertFalse(new SamsungOptions().inputs);
        openListed();
        closeSession();
        options.inputs = false;
        startApp();
        assertFalse(offered());
        PairedTv before = tvs.get(TV);
        open();
        assertEquals(TvError.UNSUPPORTED, code(sessions.inputs(TV)));
        assertEquals(TvError.UNSUPPORTED, code(sessions.selectInput(TV, "HDMI1")));
        assertNothingOpened();
        assertEquals(before, tvs.get(TV));
        assertRemoteUntouched();
    }

    @Test
    public void theRemoteSendsKeysWhileTheListIsWaiting() throws Exception {
        tv.sourcesAnswer = null;
        open();
        next(tv.inputsRequests);
        CompletableFuture<TvInput.Listed> asked = sessions.inputs(TV);
        assertRemoteUntouched();
        assertFalse(asked.isDone());
    }

    // --- the change -----------------------------------------------------------------------------------

    @Test
    public void changesAndWaitsUntilTheTvPointsToTheInput() throws Exception {
        openListed();
        assertEquals("ok", code(sessions.selectInput(TV, "HDMI1")));
        assertEquals("s/source.layer.hdmi@HDMI1", tv.source);
        assertEquals(LIST, next(tv.inputsRequests));
        assertEquals(CHANGE + " s/source.layer.hdmi@HDMI1", next(tv.inputsRequests));
        assertEquals(LIST, next(tv.inputsRequests));
        assertTrue(tv.inputsRequests.isEmpty());
        assertRemoteUntouched();
    }

    @Test
    public void anOkWithoutTheChangeIsAnErrorAndIsNotSentAgain() throws Exception {
        options.inputsConfirmMs = 300;
        tv.changes = false;
        openListed();
        assertEquals(TvError.UNCERTAIN, code(sessions.selectInput(TV, "HDMI1")));
        assertEquals(1, tv.inputsRequests.stream().filter(request -> request.startsWith(CHANGE)).count());
        assertRemoteUntouched();
    }

    @Test
    public void aChangeTheTvRefusesIsAnError() throws Exception {
        tv.changes = false;
        tv.changeStatus = "error";
        openListed();
        assertEquals(TvError.FAILED, code(sessions.selectInput(TV, "HDMI1")));
        assertEquals(1, tv.inputsRequests.stream().filter(request -> request.startsWith(CHANGE)).count());
    }

    @Test
    public void anIdOutOfTheListIsNotSent() throws Exception {
        openListed();
        for (String id : List.of("HDMI2", "s/source.layer.hdmi@HDMI1", "hdmi1", "")) {
            assertEquals(TvError.INVALID, code(sessions.selectInput(TV, id)));
        }
        assertTrue(tv.inputsRequests.stream().allMatch(LIST::equals));
    }
}
