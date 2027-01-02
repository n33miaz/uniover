package br.uniover.app.tv.core;

import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.Set;

/** One way of talking to a TV. Everything that depends on the protocol lives behind this interface. */
public interface TvFamily {
    /** The kind the page knows it by. */
    String id();

    /** Empty: the family is not offered. */
    default Set<Feature> features() {
        return Set.of();
    }

    /** Reports the TVs it sees until it finishes or the search stops. */
    default void discover(TvSearch search) throws TvError {
        throw new TvError(TvError.UNSUPPORTED);
    }

    /** Makes the TV show its code or question. */
    default TvPairing pair(InetAddress address) throws TvError {
        throw new TvError(TvError.UNSUPPORTED);
    }

    /**
     * The same for a TV of the list that needs a new pairing. One that tells, before any question, that it is another device
     * ends in {@link TvError#ANOTHER_TV}. A TV that only changed its certificate is the same one, and without an identity on
     * either side nothing is compared. {@code renewed} is {@code null} for a TV that is new here.
     */
    default TvPairing pair(InetAddress address, PairedTv renewed) throws TvError {
        return pair(address);
    }

    /** Every wait of the opening fits in {@code left}. With no time left it ends in {@link TvError#UNREACHABLE}. */
    default TvLink open(PairedTv tv, TvLink.Listener listener, TimeLeft left) throws TvError {
        throw new TvError(TvError.UNSUPPORTED);
    }

    default TvLink open(PairedTv tv, TvLink.Listener listener) throws TvError {
        return open(tv, listener, TimeLeft.NO_LIMIT);
    }

    /**
     * Asked after an opening that ended in {@link TvError#UNREACHABLE}: whether the TV may have got another address.
     * {@code false} when something still answers at the stored one, and when the TV must be left alone for now.
     */
    default boolean mayHaveMoved(PairedTv tv) {
        return false;
    }

    default boolean mayHaveMoved(PairedTv tv, TimeLeft left) {
        return mayHaveMoved(tv);
    }

    /**
     * Asked after an opening that ended in {@link TvError#NOT_PAIRED}: whether another device answers at the stored address.
     * {@code false} when nobody answers, when the device cannot be told from this TV, and when the TV must be left alone.
     */
    default boolean isAnotherAt(PairedTv tv, TimeLeft left) {
        return false;
    }

    /**
     * Whether the device at this address proves that it is this TV, by what its pairing or first session taught. It gets no
     * token and no key, and it never asks anything on its screen.
     */
    default boolean proves(PairedTv tv, InetAddress address) {
        return false;
    }

    default boolean proves(PairedTv tv, InetAddress address, TimeLeft left) {
        return proves(tv, address);
    }

    /** The TV, still with its old address here, was found at this one: what is kept by address goes along or starts clean. */
    default void moved(PairedTv tv, InetAddress address) {}

    /** Whether nobody answers at the stored address of this TV. A refusal is an answer: a device is there. */
    static boolean isGone(Dialer dialer, PairedTv tv, int port, TvLimits limits, TimeLeft left) {
        try {
            Dialer.closeQuietly(dialer.open(InetAddress.getByName(tv.address()), port, limits.sweepTimeoutMs, left));
            return false;
        } catch (TvError e) {
            return !e.refused && !left.ended();
        } catch (UnknownHostException e) {
            return false;
        }
    }

    /** An open session does not tell every change of the power, so {@link #look} is asked beside it. */
    default boolean asksPower() {
        return false;
    }

    /**
     * Asks the power of this TV beside its session, which may be closed. It never turns the TV on, never shows anything on its
     * screen and never repairs anything. Every wait of it fits in {@code left}.
     */
    default TvLook look(PairedTv tv, TimeLeft left) {
        return TvLook.NOTHING;
    }

    default TvLook look(PairedTv tv) {
        return look(tv, TimeLeft.NO_LIMIT);
    }

    /** How long a TV of this family gets the wake packet and may take to answer it. */
    default long wakeWaitMs(TvLimits limits) {
        return limits.wakeWaitMs;
    }

    /**
     * How long a TV that answers and says that it is off has to obey the packet before its button is pressed: with a button
     * that is a toggle, both together could turn it on and off again.
     */
    default long wakeSettleMs() {
        return 0;
    }

    /** What the port alone tells: a refusal is an answer too. */
    static TvLook knock(Dialer dialer, PairedTv tv, int port, TvLimits limits, TimeLeft left) {
        try {
            Dialer.closeQuietly(dialer.open(InetAddress.getByName(tv.address()), port, limits.lookConnectMs, left));
            return TvLook.ANSWERS;
        } catch (TvError e) {
            return e.refused ? TvLook.ANSWERS : TvLook.SILENT;
        } catch (UnknownHostException e) {
            return TvLook.NOTHING;
        }
    }

    /** {@code granted} or {@code missing}, as in {@link TvStatus#adb}; {@code null} when there is nothing to ask. */
    default String adb(PairedTv tv) {
        return null;
    }

    /**
     * What tells this TV from any other and is the same for every phone: something of the device itself, never of the
     * pairing, of the network or of this phone. It does not leave the app: see {@link TvIdentity}. {@code null} when the TV
     * did not tell it.
     */
    default String identity(PairedTv tv) {
        return null;
    }

    /**
     * What a PC needs to use the permission that this TV gave to this phone, its token included: the content of {@code sealed} in
     * {@code contracts/README.md}. Only {@link br.uniover.app.seal.KeySeal} may have it. The TV is not asked.
     * {@link TvError#NOT_PAIRED}: it does not accept this phone now. {@link TvError#NO_IDENTITY}: it did not tell its id yet.
     */
    default String permission(PairedTv tv) throws TvError {
        throw new TvError(TvError.UNSUPPORTED);
    }

    /** {@code false}: no TV of this family has an app with this id, so the TV is not even asked. */
    default boolean isApp(String id) {
        return true;
    }

    default void forget(PairedTv tv) {}
}
