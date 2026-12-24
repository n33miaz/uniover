package br.uniover.app.phone;

/** Remembers the last tap of the person on the app. One tap allows one thing, and only for a short time. */
final class TapWindow {

    /** The time a browser gives a page after a tap. */
    static final long TAP_MS = 5_000;

    private static final long NONE = -1;

    private final int slop;
    private float downX;
    private float downY;
    private boolean pressed;
    private long tappedAt = NONE;

    /** {@code slop}: how far, in pixels, the finger may move and still tap. */
    TapWindow(int slop) {
        this.slop = slop;
    }

    synchronized void down(float x, float y) {
        downX = x;
        downY = y;
        pressed = true;
    }

    /** The finger went up; {@code now} is on the same clock as in {@link #take}. */
    synchronized void up(float x, float y, long now) {
        if (pressed && Math.hypot(x - downX, y - downY) <= slop) {
            tappedAt = now;
        }
        pressed = false;
    }

    /** A second finger, or the system took the gesture: this is no tap. */
    synchronized void cancel() {
        pressed = false;
    }

    /** True once after each tap. */
    synchronized boolean take(long now) {
        boolean recent = tappedAt != NONE && now >= tappedAt && now - tappedAt <= TAP_MS;
        tappedAt = NONE;
        return recent;
    }

    /** Another page starts without the tap of the one before. */
    synchronized void clear() {
        pressed = false;
        tappedAt = NONE;
    }
}
