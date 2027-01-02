package br.uniover.app.vacuum;

import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.UnitFamily;
import java.util.List;

/** One way of talking to a robot vacuum. */
public interface VacuumFamily extends UnitFamily {
    /** In {@code data}: the version of the protocol, as the robot says it. */
    String VERSION = "version";

    /** Whether the app can control it. {@link VacuumCodes#NOT_KNOWN} answers everything else about one it cannot. */
    boolean knows(PairedTv robot);

    /** Whether this text can be the key of a robot. */
    boolean isKey(String key);

    /** Proves the key with one reading. {@link TvError#NOT_PAIRED}: the robot has another one. The answer has no id yet. */
    PairedTv connect(PairedTv found, String key) throws TvError;

    /**
     * Asks the maker of the platform for the key of this robot, with the access of the project of the person, which is not kept.
     * {@code region}: a word of the list of the family. Any refusal is a code of {@link VacuumCodes} or {@link TvError}.
     */
    String fetchKey(PairedTv found, String region, String accessId, String accessSecret) throws TvError;

    List<Control> read(PairedTv robot) throws TvError;

    /**
     * What a PC needs to talk to this robot, its key included: the content of {@code sealed} in {@code contracts/README.md}. Only
     * {@link br.uniover.app.seal.KeySeal} may have it. {@link TvError#NOT_PAIRED}: a part of it is not stored.
     */
    String forPc(PairedTv robot) throws TvError;

    /**
     * Sends one command once and reads the robot again. {@link TvError#UNREACHABLE} and {@link TvError#NOT_PAIRED}: nothing was
     * sent. {@link TvError#UNCERTAIN}: it was, and the robot did not confirm it.
     */
    List<Control> command(PairedTv robot, String control, Object value) throws TvError;
}
