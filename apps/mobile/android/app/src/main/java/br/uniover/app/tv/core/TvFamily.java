package br.uniover.app.tv.core;

import java.net.InetAddress;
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

    default TvLink open(PairedTv tv, TvLink.Listener listener) throws TvError {
        throw new TvError(TvError.UNSUPPORTED);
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

    /** {@code false}: no TV of this family has an app with this id, so the TV is not even asked. */
    default boolean isApp(String id) {
        return true;
    }

    default void forget(PairedTv tv) {}
}
