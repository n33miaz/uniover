package br.uniover.app.tv.adb;

import br.uniover.app.tv.core.TvFamily;

/** Android TV over network debugging. Known, not offered: every method answers {@code unsupported}. */
public final class AdbFamily implements TvFamily {

    @Override
    public String id() {
        return "adb";
    }
}
