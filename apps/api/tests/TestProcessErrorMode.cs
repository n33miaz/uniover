using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

namespace UniOver.Tests;

internal static class TestProcessErrorMode
{
    private const uint _semFailCriticalErrors = 0x0001;
    private const uint _semNoGpFaultErrorBox = 0x0002;
    private const uint _semNoOpenFileErrorBox = 0x8000;

    [ModuleInitializer]
    internal static void SuppressWindowsErrorDialogs()
    {
        if (OperatingSystem.IsWindows())
        {
            _ = SetErrorMode(_semFailCriticalErrors | _semNoGpFaultErrorBox | _semNoOpenFileErrorBox);
        }
    }

    [DllImport("kernel32.dll")]
    private static extern uint SetErrorMode(uint mode);
}
