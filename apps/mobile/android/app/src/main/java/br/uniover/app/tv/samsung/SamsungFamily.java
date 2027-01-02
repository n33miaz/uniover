package br.uniover.app.tv.samsung;

import android.os.SystemClock;
import br.uniover.app.tv.core.AcceptNotice;
import br.uniover.app.tv.core.Dialer;
import br.uniover.app.tv.core.Feature;
import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.PairedTvs;
import br.uniover.app.tv.core.PortSweep;
import br.uniover.app.tv.core.TimeLeft;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvFamily;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvLink;
import br.uniover.app.tv.core.TvLook;
import br.uniover.app.tv.core.TvPairing;
import br.uniover.app.tv.core.TvSearch;
import br.uniover.app.tv.core.Vault;
import java.io.File;
import java.net.InetAddress;
import java.net.Socket;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;

/**
 * Samsung TVs with Tizen: a WebSocket for the remote control, after somebody allows this phone on the screen, and plain
 * HTTP for who the TV is, its power, its apps and its volume.
 */
public final class SamsungFamily implements TvFamily {

    private static final long TURN_POLL_MS = 10;

    static final String ID = "samsung";
    /** What the TV gave when it allowed this phone. It goes only to the certificate seen then. */
    static final String TOKEN = "token";
    /** The id the TV has for itself: the same for every phone, whatever the pairing. */
    static final String DEVICE = "device";

    final Http http;
    final TvLimits limits;
    final SamsungOptions options;
    final PairedTvs tvs;
    final Dialer dialer;
    private final NetworkAccess network;
    private final PairAgain pairAgain;
    /** By address. Outlives a session: what was learned about where the volume is still holds. */
    private final Map<InetAddress, SamsungVolume> volumes = new ConcurrentHashMap<>();
    /** By certificate: a TV is opened by one caller at a time, see {@link #accepted}. */
    private final Map<String, ReentrantLock> turns = new ConcurrentHashMap<>();
    /** When the button that turns each TV off was pressed last, in {@link System#nanoTime}. */
    final Map<InetAddress, Long> powerPresses = new ConcurrentHashMap<>();
    /** The same, for the press that turned the TV on, until the TV says that it is on. */
    final Map<InetAddress, Long> powerOnPresses = new ConcurrentHashMap<>();
    /** The certificates of the TVs that did not answer about their inputs since the app started. */
    final Set<String> silentInputs = ConcurrentHashMap.newKeySet();

    /** {@code folder} keeps, encrypted by {@code vault}, which TVs wait for a new pairing. */
    public static SamsungFamily create(
        File folder,
        Vault vault,
        Dialer dialer,
        NetworkAccess network,
        TvLimits limits,
        PairedTvs tvs
    ) {
        return create(folder, vault, dialer, network, limits, tvs, id -> result -> {});
    }

    public static SamsungFamily create(
        File folder,
        Vault vault,
        Dialer dialer,
        NetworkAccess network,
        TvLimits limits,
        PairedTvs tvs,
        AcceptNotice notice
    ) {
        SamsungOptions options = new SamsungOptions();
        options.notice = notice;
        return new SamsungFamily(folder, vault, dialer, network, limits, options, tvs);
    }

    /** Without the list of paired TVs, for {@link SamsungOptions} that leave the inputs off. */
    SamsungFamily(
        File folder,
        Vault vault,
        Dialer dialer,
        NetworkAccess network,
        TvLimits limits,
        SamsungOptions options
    ) {
        this(folder, vault, dialer, network, limits, options, null);
    }

    SamsungFamily(
        File folder,
        Vault vault,
        Dialer dialer,
        NetworkAccess network,
        TvLimits limits,
        SamsungOptions options,
        PairedTvs tvs
    ) {
        this.tvs = tvs;
        this.dialer = dialer;
        this.network = network;
        this.limits = limits;
        this.options = options;
        http = new Http(dialer, options.httpMs, options.bodyMax);
        pairAgain = new PairAgain(
            new File(folder, "tv-samsung-pair-again"),
            vault,
            options,
            SystemClock::elapsedRealtime,
            options.date
        );
    }

    @Override
    public String id() {
        return ID;
    }

    /**
     * The page reads this once, when it starts, and for the whole family: the inputs are in it only when every paired TV of
     * the family listed its own, or the button of one that does not would stop opening its menu.
     */
    @Override
    public Set<Feature> features() {
        Set<Feature> features = EnumSet.of(
            Feature.KEY, Feature.TEXT, Feature.LAUNCH, Feature.APPS, Feature.POWER_OFF, Feature.WAKE
        );
        if (options.inputs && allListInputs()) {
            features.add(Feature.INPUTS);
        }
        return features;
    }

    private boolean allListInputs() {
        try {
            boolean all = false;
            for (PairedTv tv : tvs.all()) {
                if (ID.equals(tv.family())) {
                    all = SamsungInputs.LISTED.equals(tv.data().get(SamsungInputs.MARK));
                    if (!all) {
                        return false;
                    }
                }
            }
            return all;
        } catch (TvError e) {
            return false;
        }
    }

    @Override
    public void discover(TvSearch search) {
        PortSweep.run(dialer, options.restPort, limits, identified(search));
    }

    /** Other devices use the same port: only one that says it is a Samsung TV is reported, with the name it gives. */
    TvSearch identified(TvSearch search) {
        return new TvSearch() {
            @Override
            public boolean stopped() {
                return search.stopped();
            }

            @Override
            public TimeLeft left() {
                return search.left();
            }

            @Override
            public void found(String name, InetAddress address) {
                SamsungInfo info = info(address, search.left());
                if (info != null) {
                    search.found(info.name(), address);
                }
            }
        };
    }

    /** What the TV says now, or {@code null} without an answer. It never puts a question on the screen. */
    SamsungInfo info(InetAddress address) {
        return info(address, TimeLeft.NO_LIMIT);
    }

    SamsungInfo info(InetAddress address, TimeLeft left) {
        SamsungInfo info = SamsungInfo.parse(http.within(left).get(address, options.restPort, SamsungInfo.PATH));
        if (info != null && "on".equals(info.power())) {
            powerOnPresses.remove(address);
        }
        return info;
    }

    private static boolean isVerdict(RemoteChannel.Answer answer) {
        return answer == RemoteChannel.Answer.ACCEPTED || answer == RemoteChannel.Answer.REFUSED;
    }

    private static boolean isOff(SamsungInfo info) {
        return info != null && SamsungInfo.OFF.equals(info.power());
    }

    SamsungVolume volume(InetAddress address) {
        return volumes.computeIfAbsent(address, tv ->
            new SamsungVolume(tv, http, network, options, () -> System.nanoTime() / 1_000_000)
        );
    }

    /**
     * The place that lets the TV ask "Allow": it runs when the person chooses this TV in the app. A TV already in the list
     * gets its token first, because one that still knows it accepts without asking.
     */
    @Override
    public TvPairing pair(InetAddress address) throws TvError {
        return pair(address, null);
    }

    /** Which TV it is comes from the plain page, before the channel, whose opening alone may put the question on the screen. */
    @Override
    public TvPairing pair(InetAddress address, PairedTv renewed) throws TvError {
        SamsungInfo info = info(address);
        if (info == null) {
            throw new TvError(TvError.UNREACHABLE);
        }
        if (renewed != null && isAnother(renewed, info)) {
            throw new TvError(TvError.ANOTHER_TV);
        }
        boolean off = isOff(info) && !wasTurnedOn(address);
        for (PairedTv known : pairedAs(info.device(), address, renewed)) {
            String certificate = known.data().get(PairedTv.CERTIFICATE);
            String token = known.data().get(TOKEN);
            try {
                RemoteChannel channel = channel(address, certificate, token, TimeLeft.NO_LIMIT);
                if (off) {
                    leaveIfOff(channel, address);
                }
                return new AllowPairing(channel, token, () -> asking(address), address, info, pairAgain, limits, options);
            } catch (TvError e) {
                if (TvError.TV_OFF.equals(e.code)) {
                    throw e;
                }
                // Another certificate, which got no token, or a connection that failed: it is asked as a new TV.
            }
        }
        RemoteChannel channel = asking(address);
        if (off) {
            leaveIfOff(channel, address);
        }
        return new AllowPairing(channel, null, null, address, info, pairAgain, limits, options);
    }

    /** This phone turned it on a moment ago, and the TV may still say that it is off. */
    private boolean wasTurnedOn(InetAddress address) {
        Long pressed = powerOnPresses.get(address);
        return pressed != null && System.nanoTime() - pressed < options.powerOnRepeatMs * 1_000_000;
    }

    /**
     * A TV in standby takes the connection, which turns some models on, and shows nothing while it is off. Without an answer
     * about this phone, and still off after the wait, it is not waited for.
     */
    private void leaveIfOff(RemoteChannel channel, InetAddress address) throws TvError {
        if (!isVerdict(channel.answer(limits.connectMs)) && isOff(info(address))) {
            channel.close();
            throw new TvError(TvError.TV_OFF);
        }
    }

    /** Both told their id, and it is not the same. */
    private boolean isAnother(PairedTv tv, SamsungInfo info) {
        String device = identity(tv);
        return device != null && info.device() != null && !device.equals(info.device());
    }

    /**
     * The TVs of the list with this id: more than one when the TV changed its certificate. When one side does not tell its id,
     * the one at this address or being renewed: its token still goes only to its own certificate.
     */
    private List<PairedTv> pairedAs(String device, InetAddress address, PairedTv renewed) throws TvError {
        List<PairedTv> same = new ArrayList<>();
        if (tvs != null) {
            for (PairedTv tv : tvs.all()) {
                boolean complete = tv.data().containsKey(PairedTv.CERTIFICATE) && tv.data().containsKey(TOKEN);
                String known = identity(tv);
                boolean chosen = isAt(tv, address) || (renewed != null && tv.id().equals(renewed.id()));
                boolean matches = device == null || known == null ? chosen : device.equals(known);
                if (ID.equals(tv.family()) && complete && matches) {
                    same.add(tv);
                }
            }
        }
        return same;
    }

    private RemoteChannel asking(InetAddress address) throws TvError {
        return channel(address, null, null, TimeLeft.NO_LIMIT);
    }

    private RemoteChannel channel(InetAddress address, String certificate, String token, TimeLeft left) throws TvError {
        return new RemoteChannel(dialer, address, certificate, token, limits, options, left);
    }

    @Override
    public TvLink open(PairedTv tv, TvLink.Listener listener, TimeLeft left) throws TvError {
        String certificate = tv.data().get(PairedTv.CERTIFICATE);
        String token = tv.data().get(TOKEN);
        if (certificate == null || token == null) {
            throw new TvError(TvError.NOT_PAIRED);
        }
        InetAddress address;
        try {
            address = InetAddress.getByName(tv.address());
        } catch (UnknownHostException e) {
            throw new TvError(TvError.FAILED);
        }
        RemoteChannel channel = accepted(address, certificate, token, tv.id(), left);
        String given = channel.token();
        PairedTv now = given == null || given.equals(token) ? tv : tv.with(TOKEN, given);
        return new SamsungLink(identified(now, address, left), address, channel, this, listener);
    }

    /**
     * A connection that the TV accepted. Another opening of the same TV waits for the end of the one before it, and only
     * then looks at the rest that it may have left: two at once would ask twice on the screen.
     */
    private RemoteChannel accepted(InetAddress address, String certificate, String token, String id, TimeLeft left)
        throws TvError {
        ReentrantLock turn = turns.computeIfAbsent(certificate, any -> new ReentrantLock());
        try {
            while (!turn.tryLock(left.atMost(TURN_POLL_MS), TimeUnit.MILLISECONDS)) {
                if (left.ended()) {
                    throw new TvError(TvError.UNREACHABLE);
                }
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new TvError(TvError.UNREACHABLE);
        }
        try {
            if (pairAgain.refused(certificate)) {
                throw new TvError(TvError.NOT_PAIRED);
            }
            if (pairAgain.has(certificate) || pairAgain.rests(certificate)) {
                throw new TvError(TvError.UNREACHABLE);
            }
            RemoteChannel channel = channel(address, certificate, token, left);
            try {
                waitAccept(channel, address, id, left);
            } catch (TvError e) {
                channel.close();
                throw e;
            }
            return channel;
        } finally {
            turn.unlock();
        }
    }

    /** A TV paired before the app kept its id tells it here, once. */
    private PairedTv identified(PairedTv tv, InetAddress address, TimeLeft left) {
        SamsungInfo info = tv.data().containsKey(DEVICE) ? null : info(address, left);
        return info == null || info.device() == null ? tv : tv.with(DEVICE, info.device());
    }

    @Override
    public boolean mayHaveMoved(PairedTv tv) {
        return mayHaveMoved(tv, TimeLeft.NO_LIMIT);
    }

    @Override
    public boolean mayHaveMoved(PairedTv tv, TimeLeft left) {
        return !isLeftAlone(tv.data().get(PairedTv.CERTIFICATE))
            && (TvFamily.isGone(dialer, tv, options.remotePort, limits, left) || showsAnother(tv, left));
    }

    /** Its address went to another Samsung TV. */
    @Override
    public boolean isAnotherAt(PairedTv tv, TimeLeft left) {
        return !isLeftAlone(tv.data().get(PairedTv.CERTIFICATE)) && showsAnother(tv, left);
    }

    private boolean showsAnother(PairedTv tv, TimeLeft left) {
        try {
            SamsungInfo info = info(InetAddress.getByName(tv.address()), left);
            return info != null && isAnother(tv, info);
        } catch (UnknownHostException e) {
            return false;
        }
    }

    private boolean isLeftAlone(String certificate) {
        try {
            return pairAgain.rests(certificate) || pairAgain.has(certificate);
        } catch (TvError e) {
            return true;
        }
    }

    /** The channel says nothing when the TV goes to standby. */
    @Override
    public boolean asksPower() {
        return true;
    }

    @Override
    public long wakeWaitMs(TvLimits limits) {
        return options.wakeWaitMs;
    }

    @Override
    public long wakeSettleMs() {
        return options.wakeSettleMs;
    }

    /** By plain HTTP: opening the channel may turn some models on. */
    @Override
    public TvLook look(PairedTv tv, TimeLeft left) {
        SamsungInfo info;
        try {
            info = info(InetAddress.getByName(tv.address()), left);
        } catch (UnknownHostException e) {
            return TvLook.NOTHING;
        }
        if (info == null) {
            return TvFamily.knock(dialer, tv, options.restPort, limits, left);
        }
        if (isAnother(tv, info)) {
            return TvLook.NOTHING;
        }
        return switch (info.power()) {
            case "on" -> TvLook.ON;
            case SamsungInfo.OFF -> TvLook.STANDBY;
            default -> TvLook.ANSWERS;
        };
    }

    /** The id only leaves out the other TVs. The certificate is the proof, and no channel opens, so the TV does not ask. */
    @Override
    public boolean proves(PairedTv tv, InetAddress address) {
        return proves(tv, address, TimeLeft.NO_LIMIT);
    }

    @Override
    public boolean proves(PairedTv tv, InetAddress address, TimeLeft left) {
        String certificate = tv.data().get(PairedTv.CERTIFICATE);
        SamsungInfo info = certificate == null ? null : info(address, left);
        if (info == null || isAnother(tv, info)) {
            return false;
        }
        try {
            Socket plain = dialer.open(address, options.remotePort, limits.connectMs, left);
            Dialer.closeQuietly(PinnedConnection.over(plain, certificate, left.atMost(limits.exchangeMs)).socket());
            return true;
        } catch (TvError e) {
            return false;
        }
    }

    /**
     * The last press of the power button goes along, so a TV that is going off is not turned on again. The volume starts
     * clean: what was learned about it has the old address inside.
     */
    @Override
    public void moved(PairedTv tv, InetAddress address) {
        for (Map<InetAddress, Long> presses : List.of(powerPresses, powerOnPresses)) {
            for (InetAddress old : presses.keySet()) {
                Long pressed = isAt(tv, old) ? presses.remove(old) : null;
                if (pressed != null) {
                    presses.merge(address, pressed, Math::max);
                }
            }
        }
        volumes.keySet().removeIf(old -> old.equals(address) || isAt(tv, old));
    }

    private static boolean isAt(PairedTv tv, InetAddress address) {
        return address.getHostAddress().equals(tv.address());
    }

    @Override
    public String identity(PairedTv tv) {
        return tv.data().get(DEVICE);
    }

    @Override
    public String permission(PairedTv tv) throws TvError {
        String content = PhonePermission.of(tv);
        // A TV that refused the token would not accept it from a PC either. One that only said nothing refused nobody.
        if (pairAgain.refused(tv.data().get(PairedTv.CERTIFICATE))) {
            throw new TvError(TvError.NOT_PAIRED);
        }
        return content;
    }

    /**
     * A TV that knows the token accepts at once. One in standby may answer the connection and say nothing, or give up,
     * without having asked anything. Any other that does not accept may have the question on the screen: the same
     * connection waits a little more. After a refusal the TV is not opened again before a new pairing. One that said
     * nothing, or gave up its question, may only be slow and is still paired: it is opened a few more times, with a rest
     * between them, before a long rest, see {@link PairAgain}. A new pairing ends any rest. A TV that {@code left} gave no
     * time to answer is not one that said nothing.
     */
    private void waitAccept(RemoteChannel channel, InetAddress address, String id, TimeLeft left) throws TvError {
        long quick = Math.min(limits.connectMs, options.noticeDelayMs);
        RemoteChannel.Answer answer = channel.answer(left.atMost(quick));
        boolean on = false;
        if (!isVerdict(answer)) {
            SamsungInfo info = info(address, left);
            answer = channel.answer(0);
            if (isOff(info)) {
                // It asks nobody, but it may be waking up.
                answer = channel.answer(left.atMost(limits.connectMs - quick));
                info = isVerdict(answer) ? info : info(address, left);
                if (!isVerdict(answer) && isOff(info)) {
                    volume(address).slept();
                    throw new TvError(TvError.UNREACHABLE);
                }
            } else {
                // The token may only be slow: no question is announced within the connection allowance.
                answer = channel.answer(left.atMost(limits.connectMs - quick));
            }
            // Some models answer without telling the power.
            on = info != null;
        }
        refuseLate(answer, left);
        if (answer != RemoteChannel.Answer.ACCEPTED) {
            var ended = options.notice.begin(id);
            try {
                answer = channel.answer(left.atMost(options.acceptMs));
            } finally {
                ended.accept(switch (answer) {
                    case ACCEPTED -> AcceptNotice.Result.ACCEPTED;
                    case REFUSED -> AcceptNotice.Result.REFUSED;
                    case GAVE_UP, FAILED, CUT, SILENT -> AcceptNotice.Result.NO_ANSWER;
                });
            }
        }
        refuseLate(answer, left);
        switch (answer) {
            case ACCEPTED -> pairAgain.accepted(channel.certificate());
            case REFUSED -> {
                pairAgain.add(channel.certificate());
                throw new TvError(TvError.NOT_PAIRED);
            }
            case GAVE_UP -> {
                pairAgain.gaveUp(channel.certificate());
                throw new TvError(TvError.UNREACHABLE);
            }
            case FAILED, CUT, SILENT -> {
                pairAgain.silent(channel.certificate(), on);
                throw new TvError(TvError.UNREACHABLE);
            }
        }
    }

    private static void refuseLate(RemoteChannel.Answer answer, TimeLeft left) throws TvError {
        // A connection that the end of the request closed says nothing of the TV either.
        if (answer != RemoteChannel.Answer.ACCEPTED && answer != RemoteChannel.Answer.REFUSED && left.ended()) {
            throw new TvError(TvError.UNREACHABLE);
        }
    }

    @Override
    public void forget(PairedTv tv) {
        volumes.keySet().removeIf(address -> isAt(tv, address));
        try {
            pairAgain.remove(tv.data().get(PairedTv.CERTIFICATE));
        } catch (TvError e) {
            // A new pairing removes it too, and its rest ends by itself.
        }
    }
}
