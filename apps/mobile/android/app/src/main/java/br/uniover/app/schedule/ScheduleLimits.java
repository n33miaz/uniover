package br.uniover.app.schedule;

/** Every limit of the turning off by the phone, with its default. The page cannot change them. */
final class ScheduleLimits {

    /** How far ahead a timer may be. */
    long maxAheadMs = 24 * 60 * 60_000L;
    /** After this the TV may be in use again: nothing is sent. The same limit the server has. */
    long maxLateMs = 10 * 60_000;
    /** An alarm that rings before its time by more than this is one of a timer that changed. */
    long earlyMs = 5_000;
    /** How long a TV out of reach is tried again, only while nothing was sent. */
    long tryForMs = 2 * 60_000;
    long tryEveryMs = 10_000;
    /** The longest the phone is kept awake by one alarm: the tries and one last opening of the session. */
    long awakeMs = 4 * 60_000;
    /** The same between the alarm and the start of the service that does the work. */
    long handoverMs = 10_000;
}
