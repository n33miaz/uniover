package br.uniover.app.tv.roku;

import br.uniover.app.tv.core.TvFamily;

/** Roku TVs. Known, not offered: every method answers {@code unsupported}. */
public final class RokuFamily implements TvFamily {

    @Override
    public String id() {
        return "roku";
    }
}
