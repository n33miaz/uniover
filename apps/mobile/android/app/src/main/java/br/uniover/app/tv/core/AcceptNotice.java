package br.uniover.app.tv.core;

import java.util.function.Consumer;

/** One channel waiting for the TV to authorize this phone. Each opening ends its own notice. */
@FunctionalInterface
public interface AcceptNotice {
    enum Result { ACCEPTED, REFUSED, NO_ANSWER }

    Consumer<Result> begin(String id);
}
