package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.AcceptNotice;
import java.util.function.LongSupplier;

/** Every port, wait and size of this family, with its default. */
final class SamsungOptions {

    AcceptNotice notice = id -> result -> {};
    /** A known token normally answers within this; after it the TV is asked for its power. */
    long noticeDelayMs = 350;

    /** A refusal sooner than this after the opening is of the TV itself: a person needs longer to read and to answer. */
    long refusedAtOnceMs = 1_500;

    int remotePort = 8002;
    int restPort = 8001;
    /** The renderer (DLNA) of the TV, which knows the volume. */
    int rendererPort = 9197;
    int ssdpPort = 1900;
    String ssdpGroup = "239.255.255.250";
    /** How long one plain HTTP request may take in all, after the connection. */
    int httpMs = 3_000;
    int bodyMax = 64 * 1024;
    /** The largest message taken from the channel. The list of apps is the longest one. */
    int messageMax = 256 * 1024;
    /** How long a TV that answered the connection may take to accept the token. */
    long acceptMs = 30_000;
    /** The rest after each opening in a row that the TV accepted and left without an answer; the last one repeats. */
    long[] silentRestMs = { 0, 60_000 };
    /** After this many openings in a row without an accept, by a TV that is on, it is left alone for a long rest. */
    int silentOpenings = 3;
    /** The separate sessions in which the TV must refuse the token before only a new pairing opens it again. */
    int refusals = 2;
    /** The rest after the TV gave up its question once: it may still be on the screen. */
    long gaveUpRestMs = 60_000;
    /** The long rest of a TV that never answered; after it the token is tried once more. */
    long unansweredRestMs = 30 * 60_000;
    /** The date and time, which times the long rests: unlike the uptime, it goes on when the phone restarts. */
    LongSupplier date = () -> System.currentTimeMillis();
    /** How long the first text of a connection waits for the TV to tell whether its keyboard is open. */
    long textAnswerMs = 1_000;
    long appListMs = 5_000;
    int appProbes = 8;
    long powerPollMs = 500;
    /** How many times the power is asked before the button; without an answer it is not pressed. */
    int powerReads = 3;
    /** The button is a toggle: a second request this soon after a press repeats the first one. */
    long powerRepeatMs = 10_000;
    /** After a press that turns on, the TV may say for a while that it is still off: another press would turn it off. */
    long powerOnRepeatMs = 60_000;
    /** How long the packet, or the open channel, has to turn on a TV in standby before the button does. */
    long wakeSettleMs = 4_000;
    /** Some TVs obey the packet only a minute after they were turned off. */
    long wakeWaitMs = 65_000;
    /** How long the volume takes to settle after a key. */
    long volumeSettleMs = 800;
    /** The wait after each reading of the volume that failed. After the last one the TV counts as without the service. */
    long[] volumeRetryMs = { 5_000, 15_000, 45_000, 120_000 };
    /** After that only the use asks again (opening the remote or a volume key), never sooner than this growing rest. */
    long[] volumeRestMs = { 120_000, 300_000, 900_000, 30 * 60_000 };
    /** With a known volume it is read this often, to follow the TV's own remote. */
    long volumeFollowMs = 5_000;
    /** How long it is followed after the last use. An open session alone does not prove that somebody has the remote open. */
    long volumeFollowForMs = 60_000;
    /** Readings in a row that the volume keys do not move, before the number stops being shown. */
    int volumeStillReadings = 3;
    /** A TV that keeps turning on and off gets new readings no more often than this. */
    long volumeWokeGapMs = 60_000;
    /**
     * Lists and changes the inputs by a channel that the TV maker does not document. Off: nobody saw it work on a real TV of
     * this project yet, and nothing is opened, sent, shown or stored for it.
     */
    boolean inputs = false;
    /** A TV that knows the token accepts that channel at once: past this, its question may be on the screen. */
    long inputsAcceptMs = 5_000;
    long inputsListMs = 5_000;
    /** How long the TV may take to point to the new input, and the rest between two readings meanwhile. */
    long inputsConfirmMs = 8_000;
    long inputsPollMs = 500;
    /** After that connection failed, how long the end of the remote may take to arrive: a TV that turns off ends both. */
    long inputsEndMs = 500;
    long ssdpListenMs = 1_500;
    int ssdpAnswers = 8;
}
