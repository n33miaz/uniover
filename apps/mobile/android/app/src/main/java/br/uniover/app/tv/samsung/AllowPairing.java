package br.uniover.app.tv.samsung;

import br.uniover.app.tv.core.PairedTv;
import br.uniover.app.tv.core.TvError;
import br.uniover.app.tv.core.TvLimits;
import br.uniover.app.tv.core.TvPairing;
import java.net.InetAddress;
import java.util.Map;

/**
 * The TV is asking whether to allow this phone, unless it still knows the token of an earlier pairing. The certificate of
 * the connection that got the "Allow" is remembered.
 */
final class AllowPairing implements TvPairing {

    /** Opens a connection without a token: the TV asks. */
    interface Asking {
        RemoteChannel open() throws TvError;
    }

    private final Asking asking;
    private final InetAddress address;
    private final SamsungInfo info;
    private final PairAgain pairAgain;
    private final TvLimits limits;
    private final SamsungOptions options;
    private RemoteChannel channel;
    /** What {@link #channel} was opened with, or {@code null}. */
    private String known;
    private boolean closed;

    /** {@code known} and {@code asking} are {@code null} when {@code channel} has no token. */
    AllowPairing(
        RemoteChannel channel,
        String known,
        Asking asking,
        InetAddress address,
        SamsungInfo info,
        PairAgain pairAgain,
        TvLimits limits,
        SamsungOptions options
    ) {
        this.channel = channel;
        this.known = known;
        this.asking = asking;
        this.address = address;
        this.info = info;
        this.pairAgain = pairAgain;
        this.limits = limits;
        this.options = options;
    }

    @Override
    public Method method() {
        return Method.ALLOW;
    }

    @Override
    public PairedTv finish(String code) throws TvError {
        RemoteChannel channel = opened();
        boolean tokenRefused = false;
        if (known != null) {
            // A TV that turns the token down at once asked nobody. After that, the question may be on the screen.
            RemoteChannel.Answer first = channel.answer(Math.min(limits.connectMs, limits.pairWaitMs));
            if (first != RemoteChannel.Answer.ACCEPTED && first != RemoteChannel.Answer.SILENT) {
                tokenRefused = first == RemoteChannel.Answer.REFUSED;
                channel = askAnew();
            }
        }
        RemoteChannel.Answer answer = channel.answer(limits.pairWaitMs);
        // The session that follows opens a connection of its own, with the token.
        channel.close();
        // A new question that was refused says nothing of the token of an earlier pairing, which stays in use.
        if (answer == RemoteChannel.Answer.REFUSED && (tokenRefused || known != null)) {
            pairAgain.add(channel.certificate());
        }
        if (answer != RemoteChannel.Answer.ACCEPTED) {
            throw new TvError(why(channel, answer));
        }
        String token = channel.token() == null ? known : channel.token();
        if (token == null) {
            throw new TvError(TvError.FAILED);
        }
        pairAgain.remove(channel.certificate());
        PairedTv paired = new PairedTv(
            null,
            SamsungFamily.ID,
            info.name(),
            address.getHostAddress(),
            info.mac(),
            Map.of(PairedTv.CERTIFICATE, channel.certificate(), SamsungFamily.TOKEN, token)
        );
        return info.device() == null ? paired : paired.with(SamsungFamily.DEVICE, info.device());
    }

    private String why(RemoteChannel channel, RemoteChannel.Answer answer) {
        synchronized (this) {
            if (closed) {
                return TvError.PAIR_CLOSED;
            }
        }
        return switch (answer) {
            case REFUSED -> channel.refusedWithin(options.refusedAtOnceMs) ? TvError.REFUSED_AT_ONCE : TvError.REFUSED;
            case GAVE_UP, SILENT -> TvError.NO_ANSWER;
            case CUT -> TvError.UNREACHABLE;
            case FAILED, ACCEPTED -> TvError.FAILED;
        };
    }

    private synchronized RemoteChannel opened() throws TvError {
        if (closed) {
            throw new TvError(TvError.PAIR_CLOSED);
        }
        return channel;
    }

    private RemoteChannel askAnew() throws TvError {
        opened().close();
        RemoteChannel next = asking.open();
        synchronized (this) {
            if (!closed) {
                channel = next;
                known = null;
                return next;
            }
        }
        next.close();
        throw new TvError(TvError.PAIR_CLOSED);
    }

    @Override
    public void close() {
        RemoteChannel open;
        synchronized (this) {
            closed = true;
            open = channel;
        }
        open.close();
    }
}
