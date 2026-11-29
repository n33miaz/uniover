using System.Runtime.InteropServices;
using AwesomeAssertions;

namespace UniOver.ArchitectureTests;

/// <summary>
/// No Windows, todo executável de teste precisa começar com as caixas de erro do sistema desligadas — é o que o
/// inicializador de módulo compartilhado (<c>tests/TestProcessErrorMode.cs</c>) faz antes do ponto de entrada. Sem
/// isso, uma quebra do host antes de qualquer teste (por exemplo, o canal do <c>dotnet test</c> negado) abre o
/// diálogo modal de "Erro de Aplicativo" e o processo fica vivo até alguém fechá-lo; com isso, o processo termina
/// com código de erro e o stack trace vai para o stderr.
/// </summary>
public sealed class TestProcessErrorModeTests
{
    private const uint _semFailCriticalErrors = 0x0001;
    private const uint _semNoGpFaultErrorBox = 0x0002;
    private const uint _semNoOpenFileErrorBox = 0x8000;

    [Fact]
    public void TheTestProcessOnWindows_StartsWithTheSystemErrorDialogs_Suppressed()
    {
        Assert.SkipUnless(OperatingSystem.IsWindows(), "SetErrorMode é uma API do Windows");

        var expected = _semFailCriticalErrors | _semNoGpFaultErrorBox | _semNoOpenFileErrorBox;
        var mode = GetErrorMode();

        (mode & expected).Should().Be(expected,
            "o inicializador de módulo compartilhado desliga as caixas de erro antes de qualquer teste, " +
            "para uma quebra do host terminar o processo sem diálogo modal");
    }

    [DllImport("kernel32.dll")]
    private static extern uint GetErrorMode();
}
