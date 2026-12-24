package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.TvFamily;

/** Samsung TVs. Known, not offered: every method answers {@code unsupported}. */
public final class SamsungFamily implements TvFamily {

    @Override
    public String id() {
        return "samsung";
    }
}
