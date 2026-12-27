package br.uniover.app.climate;

import br.uniover.app.climate.ClimateState.Reading;
import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.UnitFamily;
import java.net.InetAddress;

/** One way of talking to an air conditioner. */
public interface ClimateFamily extends UnitFamily {
    /** Asks the unit for what is needed to control it. The answer has no id yet. */
    PairedTv connect(InetAddress address) throws TvError;

    Reading read(PairedTv unit) throws TvError;

    /**
     * Sends the whole state once and reads it back. {@link TvError#UNREACHABLE}: nothing was sent.
     * {@link TvError#UNCERTAIN}: it was, and the unit did not confirm it.
     */
    Reading apply(PairedTv unit, ClimateState wanted) throws TvError;
}
