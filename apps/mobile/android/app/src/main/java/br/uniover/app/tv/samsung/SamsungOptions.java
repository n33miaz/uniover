package br.uniover.app.tv.samsung;

/** Every port, wait and size of this family, with its default. */
final class SamsungOptions {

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
    /** How long a text waits for a sign of the keyboard when the TV has not told whether it is open. */
    long textAnswerMs = 1_000;
    long appListMs = 5_000;
    int appProbes = 8;
    long powerPollMs = 500;
    /** The button is a toggle: a second request this soon after a press repeats the first one. */
    long powerRepeatMs = 10_000;
    /** How long the volume takes to settle after a key. */
    long volumeSettleMs = 800;
    /** The wait after each reading of the volume that failed. After the last one the TV counts as without the service. */
    long[] volumeRetryMs = { 5_000, 15_000, 45_000, 120_000 };
    long volumeRediscoverMs = 30 * 60_000;
    /** A TV that keeps turning on and off gets new readings no more often than this. */
    long volumeWokeGapMs = 60_000;
    long ssdpListenMs = 1_500;
    int ssdpAnswers = 8;
}
