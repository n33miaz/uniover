package br.uniover.app;

import android.view.KeyEvent;
import java.util.HashSet;
import java.util.Set;

/**
 * Decides who gets each press of the two volume buttons: the page, while it asked for them, or the phone. A press belongs
 * to whoever got its start, until the button is released.
 */
class VolumeKeys {

    interface Receiver {
        void onVolume(boolean up, boolean repeat);
    }

    /** Shortest time between two deliveries of a held button; the same rate as the volume buttons on the page. */
    static final long DEFAULT_REPEAT_MS = 250;
    static final long MIN_REPEAT_MS = 100;
    static final long MAX_REPEAT_MS = 2000;

    private final Receiver receiver;
    /** Buttons held now whose press started while on. Only the UI thread, which delivers the keys, touches it. */
    private final Set<Integer> held = new HashSet<>();
    private long lastDelivery;

    // Written by the bridge thread, read by the UI thread.
    private volatile boolean on;
    private volatile long repeatMs = DEFAULT_REPEAT_MS;

    VolumeKeys(Receiver receiver) {
        this.receiver = receiver;
    }

    void enable(long requestedRepeatMs) {
        repeatMs = Math.max(MIN_REPEAT_MS, Math.min(MAX_REPEAT_MS, requestedRepeatMs));
        on = true;
    }

    void disable() {
        on = false;
    }

    boolean isOn() {
        return on;
    }

    /** True when the press is the page's, and the phone must not act on it. */
    boolean handle(KeyEvent event) {
        int code = event.getKeyCode();
        if (code != KeyEvent.KEYCODE_VOLUME_UP && code != KeyEvent.KEYCODE_VOLUME_DOWN) {
            return false;
        }
        if (event.getAction() == KeyEvent.ACTION_UP) {
            return held.remove(code);
        }
        if (event.getAction() != KeyEvent.ACTION_DOWN) {
            return false;
        }
        boolean repeat = event.getRepeatCount() > 0;
        if (!repeat) {
            // The release of an earlier press may have gone to another window.
            held.remove(code);
            if (on) {
                held.add(code);
            }
        }
        if (!held.contains(code)) {
            return false;
        }
        if (on && (!repeat || event.getEventTime() - lastDelivery >= repeatMs)) {
            lastDelivery = event.getEventTime();
            receiver.onVolume(code == KeyEvent.KEYCODE_VOLUME_UP, repeat);
        }
        return true;
    }
}
