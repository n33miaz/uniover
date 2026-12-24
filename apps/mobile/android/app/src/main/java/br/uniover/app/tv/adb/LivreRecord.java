package br.uniover.app.tv.adb;

import java.util.ArrayList;
import java.util.List;

/** What this phone changed on a TV and has to be able to undo. */
final class LivreRecord {

    /** The home screen the TV had; {@code null} when nothing was changed. */
    String factory;
    /** The other home screens it had. */
    List<String> candidates = new ArrayList<>();
    /** The packages this phone disabled. */
    List<String> disabled = new ArrayList<>();
    /** Of the last settings sent: the launcher keeps the highest one. */
    int revision;

    boolean isEmpty() {
        return factory == null && candidates.isEmpty() && disabled.isEmpty() && revision == 0;
    }
}
