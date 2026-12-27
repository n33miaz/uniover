package br.uniover.app.climate;

import br.uniover.app.tv.core.NetworkAccess;
import br.uniover.app.tv.core.TvError;

/** The network that a unit makes while it is not on the Wi-Fi of the home. */
public interface UnitNetwork extends NetworkAccess {
    /** Waits for Android and for the person. */
    void join(long waitMs) throws TvError;

    /** Gives the network back, or gives up a {@link #join} that still waits. More than once is the same as once. */
    void release();
}
