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

    default void forget(PairedTv tv) {}
}
