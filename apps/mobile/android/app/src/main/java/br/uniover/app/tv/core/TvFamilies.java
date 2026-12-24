package br.uniover.app.tv.core;

import java.util.List;
import java.util.stream.Collectors;

/** The families of this app version. Those without features are known but not offered. */
public final class TvFamilies {

    private final List<TvFamily> all;

    public TvFamilies(List<TvFamily> all) {
        this.all = all;
    }

    public List<TvFamily> offered() {
        return all.stream().filter(family -> !family.features().isEmpty()).collect(Collectors.toList());
    }

    TvFamily get(String id) throws TvError {
        for (TvFamily family : offered()) {
            if (family.id().equals(id)) {
                return family;
            }
        }
        throw new TvError(TvError.UNSUPPORTED);
    }
}
