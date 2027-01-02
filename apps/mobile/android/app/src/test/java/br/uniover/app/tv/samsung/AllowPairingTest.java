package br.uniover.app.tv.samsung;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import java.io.File;
import java.io.IOException;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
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

@RunWith(RobolectricTestRunner.class)
@ConscryptMode(ConscryptMode.Mode.OFF)
public class AllowPairingTest {

    @ClassRule
    public static final TemporaryFolder keys = new TemporaryFolder();

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private static final InetAddress HERE = InetAddress.getLoopbackAddress();
    private static final SamsungInfo INFO = new SamsungInfo("Test", null, null, "on");
    private static File ownKeys;

    private final TvLimits limits = new TvLimits();
    private final SamsungOptions options = new SamsungOptions();
    private final List<RemoteChannel> channels = new ArrayList<>();
    private FakeSamsungTv tv;
    private PairAgain pairAgain;
    private Dialer dialer;

    @BeforeClass
    public static void makeCertificate() throws Exception {
        ownKeys = FakeSamsungTv.keys(new File(keys.getRoot(), "own"));
    }

    @Before
    public void setUp() throws Exception {
        tv = new FakeSamsungTv(ownKeys);
        tv.ports(options);
        limits.pairWaitMs = 10_000;
        pairAgain = new PairAgain(new File(folder.getRoot(), "again"), new MemoryVault(), options, () -> 0L);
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
        dialer = new Dialer(network, InetAddress::isLoopbackAddress);
    }

    @After
    public void tearDown() throws Exception {
        for (RemoteChannel channel : channels) {
            channel.close();
        }
        tv.close();
    }

    private RemoteChannel channel(String pin, String token) throws TvError {
        RemoteChannel channel = new RemoteChannel(dialer, HERE, pin, token, limits, options, TimeLeft.NO_LIMIT);
        channels.add(channel);
        return channel;
    }

    private RemoteChannel asking() throws TvError {
        return channel(null, null);
    }

    /** A connection with the token of an earlier pairing, to a TV that reacts to it as {@code allow} says. */
    private RemoteChannel withToken(FakeSamsungTv.Allow allow) throws Exception {
        RemoteChannel probe = asking();
        String pin = probe.certificate();
        probe.close();
        tv.openings.poll(5, TimeUnit.SECONDS);
        tv.knownToken = null;
        tv.allow = allow;
        return channel(pin, FakeSamsungTv.TOKEN);
    }

    private AllowPairing pairing(RemoteChannel channel, String known, AllowPairing.Asking asking) {
        return new AllowPairing(channel, known, asking, HERE, INFO, pairAgain, limits, options);
    }

    private static String code(AllowPairing pairing) {
        return assertThrows(TvError.class, () -> pairing.finish(null)).code;
    }

    /** Says {@code text} once the TV is done with what it says at the start of the connection. */
    private void say(String text) throws Exception {
        do {
            try {
                tv.frame(0x89, "read");
            } catch (IOException | IndexOutOfBoundsException e) {
                // The fake does not have this connection yet.
            }
        } while (tv.pongs.poll(50, TimeUnit.MILLISECONDS) == null);
        tv.say(text);
    }

    @Test
    public void anAcceptRemembersTheCertificateAndForgetsThatItHadToPairAgain() throws Exception {
        RemoteChannel channel = asking();
        pairAgain.add(channel.certificate());

        PairedTv paired = pairing(channel, null, null).finish(null);

        assertEquals(channel.certificate(), paired.data().get(PairedTv.CERTIFICATE));
        assertEquals(FakeSamsungTv.TOKEN, paired.data().get(SamsungFamily.TOKEN));
        assertEquals(HERE.getHostAddress(), paired.address());
        assertFalse("a TV without an id adds none", paired.data().containsKey(SamsungFamily.DEVICE));
        assertFalse(pairAgain.has(channel.certificate()));
        assertFalse(channel.isOpen());
    }

    @Test
    public void anAcceptWithoutAnyTokenIsNotAPairing() throws Exception {
        tv.givenToken = "";
        RemoteChannel channel = asking();
        pairAgain.add(channel.certificate());

        assertEquals(TvError.FAILED, code(pairing(channel, null, null)));

        assertTrue(pairAgain.has(channel.certificate()));
        assertFalse(channel.isOpen());
    }

    @Test
    public void anErrorOfTheTvEndsThePairing() throws Exception {
        tv.allow = FakeSamsungTv.Allow.SILENCE;
        tv.knownToken = null;
        RemoteChannel channel = asking();
        CompletableFuture<String> ended = CompletableFuture.supplyAsync(() -> code(pairing(channel, null, null)));

        say("{\"event\":\"ms.error\"}");

        assertEquals(TvError.FAILED, ended.get(5, TimeUnit.SECONDS));
        assertFalse(channel.isOpen());
    }

    @Test
    public void theWaitForTheTokenIsNeverLongerThanTheWaitForThePerson() throws Exception {
        RemoteChannel channel = withToken(FakeSamsungTv.Allow.SILENCE);
        limits.connectMs = 60_000;
        limits.pairWaitMs = 200;
        AllowPairing pairing = pairing(channel, FakeSamsungTv.TOKEN, this::asking);

        CompletableFuture<String> ended = CompletableFuture.supplyAsync(() -> code(pairing));

        assertEquals(TvError.NO_ANSWER, ended.get(10, TimeUnit.SECONDS));
    }

    /** What a TV that refuses {@code afterMs} after the opening ends with. */
    private String refusedAfter(long afterMs) throws Exception {
        tv.allow = FakeSamsungTv.Allow.SILENCE;
        tv.knownToken = null;
        RemoteChannel channel = asking();
        CompletableFuture<String> ended = CompletableFuture.supplyAsync(() -> code(pairing(channel, null, null)));
        Thread.sleep(afterMs);
        say("{\"event\":\"ms.channel.unauthorized\"}");
        return ended.get(5, TimeUnit.SECONDS);
    }

    @Test
    public void aRefusalTooSoonForAPersonIsOfTheTvItself() throws Exception {
        options.refusedAtOnceMs = 60_000;
        assertEquals(TvError.REFUSED_AT_ONCE, refusedAfter(0));
    }

    @Test
    public void aRefusalThatTakesTimeIsOfAPerson() throws Exception {
        options.refusedAtOnceMs = 200;
        assertEquals(TvError.REFUSED, refusedAfter(400));
    }

    @Test
    public void theTimeOfTheRefusalIsTheOneOfTheTvAndNotOfWhoReadsIt() throws Exception {
        tv.allow = FakeSamsungTv.Allow.REFUSE;
        tv.knownToken = null;
        options.refusedAtOnceMs = 2_000;
        RemoteChannel channel = asking();
        assertEquals(RemoteChannel.Answer.REFUSED, channel.answer(5_000));
        Thread.sleep(2_200);

        assertEquals(TvError.REFUSED_AT_ONCE, code(pairing(channel, null, null)));
    }

    @Test
    public void aRefusedNewQuestionLeavesTheEarlierTokenInUse() throws Exception {
        for (FakeSamsungTv.Allow first : List.of(FakeSamsungTv.Allow.CUT, FakeSamsungTv.Allow.GIVE_UP)) {
            RemoteChannel channel = withToken(first);
            AllowPairing pairing = pairing(channel, FakeSamsungTv.TOKEN, () -> {
                tv.allow = FakeSamsungTv.Allow.REFUSE;
                return asking();
            });

            assertEquals(TvError.REFUSED_AT_ONCE, code(pairing));
            assertFalse(first.name(), pairAgain.has(channel.certificate()));
        }
    }

    @Test
    public void aTokenTheTvIsSlowToTakeIsNotAskedAnew() throws Exception {
        RemoteChannel channel = withToken(FakeSamsungTv.Allow.SILENCE);
        limits.connectMs = 50;
        AllowPairing pairing = pairing(channel, FakeSamsungTv.TOKEN, () -> {
            throw new AssertionError("asked anew");
        });
        CompletableFuture<PairedTv> ended = CompletableFuture.supplyAsync(() -> {
            try {
                return pairing.finish(null);
            } catch (TvError e) {
                throw new AssertionError(e.code);
            }
        });
        Thread.sleep(500);

        say("{\"event\":\"ms.channel.connect\"}");

        assertEquals(FakeSamsungTv.TOKEN, ended.get(5, TimeUnit.SECONDS).data().get(SamsungFamily.TOKEN));
    }

    @Test
    public void aTokenCutOffIsAskedAnew() throws Exception {
        RemoteChannel channel = withToken(FakeSamsungTv.Allow.CUT);
        tv.givenToken = "50607080";
        AllowPairing pairing = pairing(channel, FakeSamsungTv.TOKEN, () -> {
            tv.allow = FakeSamsungTv.Allow.ACCEPT;
            return asking();
        });

        assertEquals("50607080", pairing.finish(null).data().get(SamsungFamily.TOKEN));
    }

    @Test
    public void aTokenTurnedDownIsNotKeptForTheNewQuestion() throws Exception {
        RemoteChannel channel = withToken(FakeSamsungTv.Allow.REFUSE);
        tv.givenToken = "";
        AllowPairing pairing = pairing(channel, FakeSamsungTv.TOKEN, () -> {
            tv.allow = FakeSamsungTv.Allow.ACCEPT;
            return asking();
        });

        assertEquals(TvError.FAILED, code(pairing));
    }

    @Test
    public void aNewQuestionThatCannotBeAskedTellsWhy() throws Exception {
        RemoteChannel channel = withToken(FakeSamsungTv.Allow.REFUSE);
        AllowPairing pairing = pairing(channel, FakeSamsungTv.TOKEN, () -> {
            throw new TvError(TvError.UNREACHABLE);
        });

        assertEquals(TvError.UNREACHABLE, code(pairing));
        assertFalse(channel.isOpen());
    }

    @Test
    public void givingUpWhileTheNewQuestionOpensClosesIt() throws Exception {
        RemoteChannel channel = withToken(FakeSamsungTv.Allow.REFUSE);
        AllowPairing[] pairing = new AllowPairing[1];
        pairing[0] = pairing(channel, FakeSamsungTv.TOKEN, () -> {
            RemoteChannel next = asking();
            pairing[0].close();
            return next;
        });

        assertEquals(TvError.PAIR_CLOSED, code(pairing[0]));

        assertFalse(channels.get(channels.size() - 1).isOpen());
    }

    @Test
    public void aClosedPairingCannotBeFinished() throws Exception {
        RemoteChannel channel = asking();
        AllowPairing pairing = pairing(channel, null, null);

        pairing.close();
        pairing.close();

        assertFalse(channel.isOpen());
        assertEquals(TvError.PAIR_CLOSED, code(pairing));
    }
}
