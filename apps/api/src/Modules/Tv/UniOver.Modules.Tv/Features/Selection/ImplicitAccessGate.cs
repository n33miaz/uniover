namespace UniOver.Modules.Tv.Features.Selection;

/// <summary>
/// Closed until this process has read, or written, the committed record that the last conversion of implicit access finished
/// (ADR 0043, step d). While it is closed nobody may be told which TVs they see: the answer "you have no TV" could be wrong.
/// It never closes again, because the record is never removed.
/// </summary>
internal sealed class ImplicitAccessGate
{
    private volatile bool _open;

    public bool IsOpen => _open;

    public void Open() => _open = true;

    public void EnsureOpen()
    {
        if (!_open)
        {
            throw new ImplicitAccessNotSettledException();
        }
    }
}

/// <summary>The rule of visibility was asked before the last conversion was known to have finished.</summary>
internal sealed class ImplicitAccessNotSettledException()
    : InvalidOperationException("The last conversion of implicit TV access is not known to have finished.");
