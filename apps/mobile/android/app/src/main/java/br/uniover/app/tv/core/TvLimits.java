package br.uniover.app.tv.core;

/** Every limit of the native TV control, with its default. The page cannot change them. */
public final class TvLimits {

    public long searchMs = 8_000;
    public long searchGapMs = 10_000;
    public long foundTtlMs = 5 * 60_000;
    public int sweepThreads = 32;
    public int sweepTimeoutMs = 500;
    /** How many times a search by port asks an address that stays silent. */
    public int sweepPasses = 2;
    public int pairStarts = 5;
    public long pairWindowMs = 10 * 60_000;
    /** How long a pairing waits for the code or for "Allow". */
    public long pairWaitMs = 2 * 60_000;
    /** Codes a pairing takes in all, while the phone itself notices that they are mistyped. */
    public int pairTries = 3;
    /** How long a TLS handshake, or the messages of a pairing on each side of the code, may take in all. */
    public long exchangeMs = 15_000;
    /** How long giving the permission of a TV to a PC may take in all: the life of a delivery on the PC. */
    public long permissionMs = 5 * 60_000;
    public int keysPerSecond = 12;
    /** Commands that may wait behind the one running, per TV. */
    public int queue = 6;
    public long keyMaxAgeMs = 1_500;
    public int connectMs = 5_000;
    /** The TV pings every few seconds; a silence longer than this is a lost connection. */
    public int silenceMs = 16_000;
    public long powerOffConfirmMs = 4_000;
    public long hiddenCloseMs = 30_000;
    /**
     * A session used this long before the app was hidden had the remote on the screen, and opens again when the app comes
     * back. The remote asks for its session every 2 minutes, so this is a little more.
     */
    public long frontUsedMs = 150_000;
    /** Without a command or a wake for this long the connection closes. */
    public long idleCloseMs = 5 * 60_000;
    /** Between two looks for idle connections, only while there is one. */
    public long idleCheckMs = 30_000;
    /** The thread of a TV without work ends after this; the next command starts another. */
    public long laneIdleMs = 30_000;
    public int textMax = 200;
    /** The longest app name taken from a TV: Android package names are shorter. */
    public int appMax = 255;
    /** State changes of one TV that reach the page. Above the key rate, so a held volume button is followed. */
    public int statesPerSecond = 20;
    /** After this pause, a text unrelated to the last one starts a new field. */
    public long textIdleMs = 20_000;
    public int adbConnectMs = 3_000;
    /** How long one command, or the greeting with a key the TV knows, may take in all. */
    public long adbCommandMs = 5_000;
    /** The longest output of a command, in bytes. */
    public int adbOutputMax = 512 * 1024;
    /** How long the notice of the TV waits for the person. */
    public long adbAllowMs = 90_000;
    /** How long opening a session may take when the remote service has to be started again. */
    public long restartMs = 20_000;
    public long restartProbeMs = 1_000;
    /** The rest after each start of the service that did not help; the last one repeats. */
    public long[] restartRestMs = { 60_000, 120_000, 300_000, 600_000 };
    /** How long a TV has to tell its volume before it is asked. */
    public long volumeWaitMs = 2_000;
    public int[] wakePorts = { 9, 7 };
    /**
     * After the first wake packet, how long a TV has to answer, and the rest between two tries, which is also the least time
     * between two packets. With the last try to connect, the wait has to fit in the time that the page gives to a wake.
     */
    public long wakeWaitMs = 50_000;
    public long wakeRetryMs = 1_000;
    /** After the button, how long a TV has to say that it is on, and the rest between two questions meanwhile. */
    public long powerOnConfirmMs = 10_000;
    public long powerOnPollMs = 500;
    /**
     * How long a request to turn a TV on may take in all, from the moment it is made. After it nothing else is sent for it.
     * Shorter than what the page waits, which is 100 s.
     */
    public long turnOnMs = 90_000;
    /** Between two searches for a paired TV that left its address, so a TV that is off is not searched for on each tap. */
    public long findAgainGapMs = 30_000;
    /** Between two questions about the power of a TV, only while its remote is on the screen. */
    public long lookMs = 10_000;
    /** The same, while a TV that spoke stays silent. */
    public long lookAgainMs = 2_000;
    /** How long a TV may take to accept the connection of that question: in standby its Wi-Fi sleeps between two beacons. */
    public int lookConnectMs = 1_500;
    /** This many questions in a row without an answer, and the time below, make a TV off. */
    public int offSilences = 3;
    /** The silence of a TV that had said that it was going off. */
    public long offAfterStandbyMs = 5_000;
    /** The silence of a TV that was on: longer, because a Wi-Fi that drops may come back. */
    public long offAfterOnMs = 15_000;
    /** After this a cleanup starts no other step. The values of the cleanup are the ones of the agent. */
    public long cleanupBudgetMs = 15_000;
    /** The pause for the app in front to go back, and for the system to give the memory back. */
    public long cleanupSettleMs = 1_000;
    /** One step of TV Livre: Android may reorganise the home screen meanwhile. */
    public long toolCommandMs = 15_000;
    /** A file on its way to the TV, or its installation. */
    public long pushMs = 120_000;
    /** An app that opened and is still there after this pause runs. */
    public long launcherStartMs = 1_500;
    public int photoMaxBytes = 400 * 1024;
    /** Only keeps a wrong file out: the launcher has some tens of KB. */
    public int launcherMaxBytes = 5 * 1024 * 1024;
    public long downloadMs = 60_000;
}
