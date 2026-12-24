package br.uniover.app.tv.androidtv;

/** Where the remote service of an Android TV listens. */
record Ports(int remote, int pairing) {
    static final Ports DEFAULT = new Ports(6466, 6467);
}
