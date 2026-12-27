package br.uniover.app.tv.roku;

/**
 * Where a Roku listens and how much one request may take in all: time, connection included, and bytes of the answer. Then
 * how long a Roku told to turn on has to say that it is on, and the rest between two questions about it.
 */
record RokuOptions(int port, int connectMs, int totalMs, int maxBytes, long powerOnMs, long powerOnGapMs) {
    static final RokuOptions DEFAULT = new RokuOptions(8060, 1_500, 3_000, 256 * 1024);

    RokuOptions(int port, int connectMs, int totalMs, int maxBytes) {
        this(port, connectMs, totalMs, maxBytes, 5_000, 500);
    }
}
