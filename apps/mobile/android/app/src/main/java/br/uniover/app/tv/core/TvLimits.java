package br.uniover.app.tv.core;

/** Every limit of the native TV control, with its default. The page cannot change them. */
public final class TvLimits {

    public long searchMs = 8_000;
    public long searchGapMs = 10_000;
    public long foundTtlMs = 5 * 60_000;
    public int sweepThreads = 32;
    public int sweepTimeoutMs = 500;
    public int pairStarts = 5;
    public long pairWindowMs = 10 * 60_000;
    /** How long a pairing waits for the code or for "Allow". */
    public long pairWaitMs = 2 * 60_000;
    /** How long a TLS handshake, or the messages of a pairing on each side of the code, may take in all. */
    public long exchangeMs = 15_000;
    public int keysPerSecond = 12;
    /** Commands that may wait behind the one running, per TV. */
    public int queue = 6;
    public long keyMaxAgeMs = 1_500;
    public int connectMs = 5_000;
    /** The TV pings every few seconds; a silence longer than this is a lost connection. */
    public int silenceMs = 16_000;
    public long powerOffConfirmMs = 4_000;
    public long hiddenCloseMs = 30_000;
    /** Without a command or a wake for this long the connection closes. */
    public long idleCloseMs = 5 * 60_000;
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
}
