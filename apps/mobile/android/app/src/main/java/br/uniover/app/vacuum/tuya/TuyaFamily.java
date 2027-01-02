package br.uniover.app.vacuum.tuya;

import br.uniover.app.tv.core.AddressRules;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.LocalNetwork;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.vacuum.Control;
import br.uniover.app.vacuum.VacuumCodes;
import br.uniover.app.vacuum.VacuumFamily;
import br.uniover.app.vacuum.VacuumLimits;
import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.security.GeneralSecurityException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.regex.Pattern;
import org.json.JSONObject;

/** Robots of the Tuya platform: announcements over UDP, and messages over TCP encrypted with a key that the person gives. */
public final class TuyaFamily implements VacuumFamily {

    static final String ID = "tuya";
    /** The only version this family speaks. The others are found and receive nothing. */
    static final String SPOKEN = "3.3";
    private static final String KEY = "key";
    private static final Pattern KEY_SHAPE = Pattern.compile("[\\x21-\\x7e]{" + TuyaCipher.KEY_BYTES + "}");
    private static final int ANNOUNCEMENT_MAX = 4096;
    /** How long each port is listened to before the next one. What arrives at the others waits. */
    private static final int TURN_MS = 50;

    private interface Talk<T> {
        T in(TuyaSession session) throws TvError;
    }

    private final NetworkAccess network;
    private final Function<LocalNetwork, InetAddress> broadcast;
    private final AddressRules.Check rule;
    private final Dialer dialer;
    private final Supplier<AutoCloseable> broadcasts;
    private final VacuumLimits limits;
    private final TuyaCloud cloud;
    /**
     * An address, a robot and a key that it refused. A robot may stop answering after many wrong ones, so none goes again by
     * itself: only when the person gives it to {@link #connect}.
     */
    private final Set<List<String>> refused = ConcurrentHashMap.newKeySet();

    /**
     * {@code broadcast}: where a search goes on a network, or {@code null} on one where none may be sent. {@code broadcasts}
     * keeps Android hearing what is sent to the whole network, until it is closed.
     */
    public TuyaFamily(
        NetworkAccess network,
        Function<LocalNetwork, InetAddress> broadcast,
        AddressRules.Check rule,
        Supplier<AutoCloseable> broadcasts,
        VacuumLimits limits,
        TuyaCloud cloud
    ) {
        this.network = network;
        this.broadcast = broadcast;
        this.rule = rule;
        this.dialer = new Dialer(network, rule);
        this.broadcasts = broadcasts;
        this.limits = limits;
        this.cloud = cloud;
    }

    @Override
    public String id() {
        return ID;
    }

    @Override
    public String identity(PairedTv robot) {
        return robot.data().get(TuyaAnnouncement.DEVICE);
    }

    // --- which robots there are ---------------------------------------------------------------------

    /** One at a time: the ports are fixed, and a second search would not have them. */
    @Override
    public synchronized void search(Search search) throws TvError {
        NetworkAccess home = network.snapshot();
        InetAddress all = home == null ? null : broadcast.apply(home.current());
        if (all == null) {
            throw new TvError(TvError.NO_NETWORK);
        }
        List<DatagramSocket> ports = new ArrayList<>();
        AutoCloseable hearing = broadcasts.get();
        try {
            for (int port : limits.tuyaHeard) {
                listenTo(home, port, ports);
            }
            if (ports.isEmpty()) {
                throw new TvError(TvError.FAILED);
            }
            ask(home, all);
            hear(ports, search);
        } finally {
            ports.forEach(Dialer::closeQuietly);
            Dialer.closeQuietly(hearing);
        }
    }

    /** A port that another app has is left out: sharing it could leave one of the two deaf. */
    private static void listenTo(NetworkAccess home, int port, List<DatagramSocket> ports) {
        DatagramSocket socket = null;
        try {
            socket = new DatagramSocket(null);
            home.bind(socket);
            socket.bind(new InetSocketAddress(port));
            ports.add(socket);
        } catch (IOException | RuntimeException e) {
            Dialer.closeQuietly(socket);
        }
    }

    /** Once. Without it only the devices that announce themselves are found. */
    private void ask(NetworkAccess home, InetAddress all) {
        try (DatagramSocket socket = new DatagramSocket()) {
            byte[] question = TuyaAnnouncement.question(home.current().address());
            home.bind(socket);
            socket.setBroadcast(true);
            int port = limits.tuyaHeard[limits.tuyaHeard.length - 1];
            socket.send(new DatagramPacket(question, question.length, all, port));
        } catch (IOException | GeneralSecurityException | RuntimeException e) {
            // The search goes on with what is announced.
        }
    }

    private void hear(List<DatagramSocket> ports, Search search) {
        long until = System.nanoTime() + limits.searchMs * 1_000_000L;
        DatagramPacket packet = new DatagramPacket(new byte[ANNOUNCEMENT_MAX], ANNOUNCEMENT_MAX);
        while (System.nanoTime() - until < 0) {
            for (DatagramSocket port : ports) {
                packet.setLength(ANNOUNCEMENT_MAX);
                try {
                    port.setSoTimeout(TURN_MS);
                    port.receive(packet);
                } catch (SocketTimeoutException e) {
                    continue;
                } catch (IOException e) {
                    // The network ended: nothing else comes.
                    return;
                }
                InetAddress from = packet.getAddress();
                Map<String, String> said = rule.allows(from)
                    ? TuyaAnnouncement.read(Arrays.copyOf(packet.getData(), packet.getLength()))
                    : null;
                if (said != null && !search.found(name(said), said.get(TuyaAnnouncement.DEVICE), from, said)) {
                    return;
                }
            }
        }
    }

    private static String name(Map<String, String> said) {
        TuyaProfile profile = TuyaProfile.of(said.get(TuyaAnnouncement.PRODUCT));
        return profile == null ? null : profile.name();
    }

    // --- its key ------------------------------------------------------------------------------------

    @Override
    public boolean isKey(String key) {
        return key != null && KEY_SHAPE.matcher(key).matches();
    }

    /** The cloud is not asked about a robot that the app cannot control. */
    @Override
    public String fetchKey(PairedTv found, String region, String accessId, String accessSecret) throws TvError {
        known(found);
        String key = cloud.key(identity(found), region, accessId, accessSecret);
        if (!isKey(key)) {
            throw new TvError(TvError.FAILED);
        }
        return key;
    }

    @Override
    public PairedTv connect(PairedTv found, String key) throws TvError {
        PairedTv robot = found.with(KEY, key);
        refused.remove(attempt(robot, addressOf(robot)));
        read(robot);
        return robot;
    }

    @Override
    public boolean proves(PairedTv robot, InetAddress address) {
        try {
            talk(robot, address, TuyaSession::read);
            return true;
        } catch (TvError e) {
            return false;
        }
    }

    // --- its state ----------------------------------------------------------------------------------

    @Override
    public boolean knows(PairedTv robot) {
        return profile(robot) != null;
    }

    private static TuyaProfile profile(PairedTv robot) {
        boolean spoken = SPOKEN.equals(robot.data().get(VERSION));
        return spoken ? TuyaProfile.of(robot.data().get(TuyaAnnouncement.PRODUCT)) : null;
    }

    private static TuyaProfile known(PairedTv robot) throws TvError {
        TuyaProfile profile = profile(robot);
        if (profile == null) {
            throw new TvError(VacuumCodes.NOT_KNOWN);
        }
        return profile;
    }

    @Override
    public List<Control> read(PairedTv robot) throws TvError {
        return known(robot).controls(talk(robot, addressOf(robot), TuyaSession::read));
    }

    @Override
    public String forPc(PairedTv robot) throws TvError {
        known(robot);
        String key = robot.data().get(KEY);
        String device = identity(robot);
        if (key == null || device == null || robot.address() == null) {
            throw new TvError(TvError.NOT_PAIRED);
        }
        return new JSONObject(
            Map.of(
                "key", key,
                "device", device,
                "product", robot.data().get(TuyaAnnouncement.PRODUCT),
                "version", robot.data().get(VERSION),
                "address", robot.address()
            )
        ).toString();
    }

    /** Reads first: a robot that does not answer, or that has another key, gets no command. */
    @Override
    public List<Control> command(PairedTv robot, String control, Object value) throws TvError {
        TuyaProfile profile = known(robot);
        Map<String, Object> points = profile.points(control, value);
        return talk(robot, addressOf(robot), session -> {
            session.read();
            session.send(points);
            try {
                return profile.controls(session.read());
            } catch (TvError e) {
                throw new TvError(TvError.UNCERTAIN);
            }
        });
    }

    /** Every connection passes here: none is opened to a robot without a profile, nor with a key that it already refused. */
    private <T> T talk(PairedTv robot, InetAddress address, Talk<T> talk) throws TvError {
        known(robot);
        List<String> attempt = attempt(robot, address);
        if (refused.contains(attempt)) {
            throw new TvError(TvError.NOT_PAIRED);
        }
        try (
            TuyaSession session = new TuyaSession(
                dialer.open(address, limits.tuyaPort, limits.connectMs),
                identity(robot),
                robot.data().get(KEY),
                limits.answerMs
            )
        ) {
            return talk.in(session);
        } catch (TvError e) {
            if (TvError.NOT_PAIRED.equals(e.code)) {
                refused.add(attempt);
            }
            throw e;
        }
    }

    private List<String> attempt(PairedTv robot, InetAddress address) {
        return List.of(address.getHostAddress(), identity(robot), robot.data().get(KEY));
    }

    private static InetAddress addressOf(PairedTv robot) throws TvError {
        try {
            return InetAddress.getByName(robot.address());
        } catch (UnknownHostException e) {
            throw new TvError(TvError.FAILED);
        }
    }
}
