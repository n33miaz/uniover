package br.uniover.app.tv.roku;

/** Where a Roku listens and how much one request may take in all: time, connection included, and bytes of the answer. */
record RokuOptions(int port, int connectMs, int totalMs, int maxBytes) {
    static final RokuOptions DEFAULT = new RokuOptions(8060, 1_500, 3_000, 256 * 1024);
}
