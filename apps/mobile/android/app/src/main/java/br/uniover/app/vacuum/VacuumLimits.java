package br.uniover.app.vacuum;

import br.uniover.app.tv.core.UnitLimits;

/** Every limit of the control of robot vacuums, with its default. The page cannot change them. */
public final class VacuumLimits extends UnitLimits {

    public int tuyaPort = 6668;
    /** Where the announcements arrive: versions 3.1, 3.3 and 3.5. The last one also takes the question. */
    public int[] tuyaHeard = { 6666, 6667, 7000 };
    /** How long a search listens. A robot announces itself every few seconds. */
    public int searchMs = 20_000;
    public int connectMs = 3_000;
    /** How long a robot has to answer one message. */
    public int answerMs = 3_000;
    /** How long the cloud of the maker has for each of its two answers, connection included. */
    public int cloudMs = 10_000;
    /** Far above what the cloud says of one device. */
    public int cloudBytes = 64 * 1024;
    /** How long giving the key of a robot to a PC may take in all: the life of a delivery on the PC. */
    public long keyMs = 5 * 60_000;

    public VacuumLimits() {
        // Lamps and plugs of the same platform are found too.
        foundMax = 128;
    }
}
