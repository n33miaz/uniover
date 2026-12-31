package br.uniover.app.tv.androidtv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import br.uniover.app.tv.adb.FakeAdbd;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.MemoryVault;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.QuietWake;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvFamilies;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvPairing;
import br.uniover.app.tv.core.TvSessions;
import br.uniover.app.tv.core.TvStatus;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.net.ConnectException;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.Socket;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BooleanSupplier;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** The button that turns on a TV in standby, from the phone to a fake TV on loopback. */
public class PowerOnTest {

    private static final String TV = "tv";
    private static final String START_SERVICE =
        "am start-foreground-service -a com.android.athome.START_SERVICE " +
        "-n com.google.android.tv.remote.service/.RemoteService";

    @Rule
    public final TemporaryFolder folder = new TemporaryFolder();

    private final AtomicLong now = new AtomicLong(1_000_000);
    private final TvLimits limits = new TvLimits();
    /** How much the time moves each time a session looks at it. */
    private volatile long step;
    /** Until then the TV refuses every connection. */
    private volatile long answersAt;
    private volatile String power;
    private PairedTvs tvs;
    private FakeAndroidTv tv;
    private FakeAdbd adbd;
    private TvSessions sessions;

    @Before
    public void setUp() throws Exception {
        tv = new FakeAndroidTv();
        adbd = new FakeAdbd();
        // The packet has tests of its own; none leaves this computer.
        limits.wakePorts = new int[0];
        // The fake TV answers at once, so one that stays off is known soon.
        limits.powerOnConfirmMs = 500;
        limits.powerOnPollMs = 20;
        MemoryVault vault = new MemoryVault();
        tvs = new PairedTvs(new File(folder.getRoot(), "tvs"), vault);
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
        Dialer dialer = new Dialer(network, InetAddress::isLoopbackAddress);
        AndroidTvFamily family = new AndroidTvFamily(
            dialer,
            new WrappedIdentity(new File(folder.getRoot(), "identity"), vault),
            (type, search) -> {},
            limits,
            tv.ports(),
            adbd.client(dialer, tvs, limits, now::get),
            now::get
        );
        try (TvPairing pairing = family.pair(InetAddress.getLoopbackAddress())) {
            PairedTv accepted = pairing.finish(tv.codes.poll(5, TimeUnit.SECONDS));
            tvs.put(new PairedTv(TV, "android", accepted.name(), accepted.address(), accepted.mac(), accepted.data()));
        }
        sessions = new TvSessions(
            new TvFamilies(List.of(family)),
            tvs,
            network,
            InetAddress::isLoopbackAddress,
            limits,
            () -> now.addAndGet(step),
            new TvSessions.Events() {
                @Override
                public void state(String id, TvStatus status) {
                    power = status.state.power();
                }

                @Override
                public void pairing(String id, String phase, PairedTv paired, String error) {}
            }
        );
    }

    @After
    public void tearDown() throws Exception {
        sessions.close();
        tv.close();
        adbd.close();
    }

    private static void until(BooleanSupplier done) throws Exception {
        for (int i = 0; i < 500 && !done.getAsBoolean(); i++) {
            Thread.sleep(10);
        }
        assertTrue(done.getAsBoolean());
    }

    private void wake(boolean on) throws Exception {
        assertTrue(sessions.wake(TV, on).get(5, TimeUnit.SECONDS).reachable);
    }

    /** The press of a key, as the fake TV writes it down. */
    private static String press(int code) throws Exception {
        byte[] sent = RemoteMessages.key(code, TvLink.Direction.SHORT).framed();
        return ProtoTest.hex(Proto.read(new ByteArrayInputStream(sent)).raw());
    }

    /** How many times the button reached the TV. A key sent after it shows that nothing else is on the way. */
    private long presses() throws Exception {
        String button = press(RemoteKeys.POWER);
        String mark = press(RemoteKeys.code("HOME"));
        sessions.key(TV, "HOME", TvLink.Direction.SHORT, limits.keyMaxAgeMs).get(5, TimeUnit.SECONDS);
        long count = 0;
        while (true) {
            String next = tv.received.poll(5, TimeUnit.SECONDS);
            assertTrue("the key arrived", next != null);
            if (next.equals(mark)) {
                return count;
            }
            count += next.equals(button) ? 1 : 0;
        }
    }

    /** Somebody turns the TV off by its own control, and the session ends. */
    private void turnedOffThere() throws Exception {
        tv.on = false;
        for (Socket session : tv.sessions) {
            session.close();
        }
        until(() -> !reachable());
    }

    private boolean reachable() {
        try {
            return sessions.list().get(0).status().reachable;
        } catch (TvError e) {
            return true;
        }
    }

    @Test
    public void turnsOnATvInStandbyWithOnePress() throws Exception {
        tv.on = false;
        wake(true);
        assertEquals(1, presses());
        until(() -> "on".equals(power));
        wake(true);
        assertEquals("the TV is on", 0, presses());
    }

    @Test
    public void doesNotPressAgainRightAfterAPress() throws Exception {
        tv.on = false;
        wake(true);
        assertEquals(1, presses());
        until(() -> "on".equals(power));
        turnedOffThere();
        wake(true);
        assertEquals(0, presses());
        now.addAndGet(TvMemory.POWER_REPEAT_MS);
        wake(true);
        assertEquals(1, presses());
    }

    @Test
    public void doesNotTurnOnATvThatIsStillGoingOff() throws Exception {
        wake(false);
        assertEquals("off", sessions.powerOff(TV).get(5, TimeUnit.SECONDS));
        assertEquals(1, presses());
        wake(true);
        assertEquals(0, presses());
    }

    @Test
    public void pressesNothingWhenTheTvIsOnOrThePersonDidNotAsk() throws Exception {
        wake(true);
        assertEquals(0, presses());
        turnedOffThere();
        wake(false);
        assertEquals(0, presses());
    }

    /** The TV said that it went on, so the press that did it does not hide the next request. */
    @Test
    public void turnsOffATvItHasJustTurnedOn() throws Exception {
        tv.on = false;
        wake(true);
        until(() -> "on".equals(power));
        assertEquals("off", sessions.powerOff(TV).get(5, TimeUnit.SECONDS));
        assertEquals(2, presses());
    }

    /** With the limits of the app, and without the debugging port. */
    @Test
    public void waitsForATvThatOnlyAnswersAfterFortySeconds() throws Exception {
        tvs.change(TV, known -> known.withMac("02:00:5E:10:20:30"));
        limits.wakePorts = new TvLimits().wakePorts;
        QuietWake.on(sessions);
        step = 100;
        answersAt = now.get() + 40_000;
        assertEquals("on", sessions.wake(TV, true).get(20, TimeUnit.SECONDS).turnOn);
    }

    /** The time ends with the start of the service on its way: "expired" or "unreachable" would let another way press too. */
    @Test(timeout = 30_000)
    public void aWakeThatReachesItsLimitWhileItRunsIsUncertain() throws Exception {
        wake(false);
        sessions.allowAdb(TV).get(5, TimeUnit.SECONDS);
        tv.stopService();
        until(() -> !reachable());
        AtomicBoolean asked = new AtomicBoolean();
        adbd.effects.put(START_SERVICE, () -> {
            asked.set(true);
            now.addAndGet(limits.turnOnMs);
        });
        ExecutionException end = assertThrows(
            ExecutionException.class,
            () -> sessions.wake(TV, true).get(10, TimeUnit.SECONDS)
        );
        assertTrue(asked.get());
        assertEquals(TvError.UNCERTAIN, ((TvError) end.getCause()).code);
    }

    /** The TV does not answer the start of its service, and the person leaves the app meanwhile. */
    @Test(timeout = 30_000)
    public void hidingTheAppDuringTheRestartEndsTheWakeAtOnce() throws Exception {
        wake(false);
        sessions.allowAdb(TV).get(5, TimeUnit.SECONDS);
        tv.stopService();
        until(() -> !reachable());
        limits.adbCommandMs = 15_000;
        adbd.mute = START_SERVICE;
        CompletableFuture<TvStatus> waking = sessions.wake(TV, true);
        until(() -> adbd.commands.contains(START_SERVICE));
        sessions.setVisible(false);
        ExecutionException end = assertThrows(ExecutionException.class, () -> waking.get(2, TimeUnit.SECONDS));
        assertEquals(TvError.UNCERTAIN, ((TvError) end.getCause()).code);
    }
}
