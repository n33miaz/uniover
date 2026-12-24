package br.uniover.app.tv.samsung;

/**
 * Tells when the level of the TV stays the same whatever the volume keys do. With the sound in a sound bar or in another
 * HDMI device some TVs always answer the same number, which is not the one of the sound. Only a reading after the keys
 * settled counts, with keys to one side only and away from the end of the scale. Any change makes the level good again.
 */
final class StillLevel {

    private final int readingsNeeded;
    private Integer level;
    private Integer before;
    private boolean up;
    private boolean down;
    private int readings;

    StillLevel(int readingsNeeded) {
        this.readingsNeeded = readingsNeeded;
    }

    /** A volume key is about to go out. */
    synchronized void pressed(boolean louder) {
        if (!up && !down) {
            before = level;
        }
        up |= louder;
        down |= !louder;
    }

    /** The keys of a session that ended prove nothing in the next one. */
    synchronized void forgetKeys() {
        up = false;
        down = false;
    }

    /** {@code settled}: the reading that follows the keys. {@code true} when {@code now} is the level of the sound. */
    synchronized boolean good(int now, boolean settled) {
        boolean moved = level != null && level != now;
        level = now;
        if (settled && (up || down)) {
            moved |= before == null || before != now;
            if (!moved && up != down && now != (up ? 100 : 0)) {
                readings++;
            }
            forgetKeys();
        }
        if (moved) {
            readings = 0;
        }
        return readings < readingsNeeded;
    }
}
