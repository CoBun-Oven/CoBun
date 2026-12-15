using System;
using System.Threading;
using System.Threading.Tasks;

public static class ViewStartupTests
{
    public static async Task RunAsync()
    {
        var hung = new TaskCompletionSource<bool>();
        int starts = 0, resets = 0;
        await CoBun.ViewStartup.OpenAsync(() => ++starts == 1 ? (Task)hung.Task : Task.CompletedTask,
            () => resets++, TimeSpan.Zero, CancellationToken.None);
        hung.SetException(new ObjectDisposedException("old view"));
        if (starts != 2 || resets != 1) throw new Exception("Unexpected retry count");
        try
        {
            var stalled = new TaskCompletionSource<bool>();
            await CoBun.ViewStartup.OpenAsync(() => stalled.Task, () => resets++,
                TimeSpan.Zero, CancellationToken.None);
            throw new Exception("Repeated stall was not reported");
        }
        catch (TimeoutException) { }
        using (var closing = new CancellationTokenSource())
        {
            var abandoned = new TaskCompletionSource<bool>();
            var work = CoBun.ViewStartup.OpenAsync(() => abandoned.Task, () => resets++,
                TimeSpan.FromMinutes(1), closing.Token);
            closing.Cancel();
            try { await work; throw new Exception("Closed window retried"); }
            catch (OperationCanceledException) { }
            abandoned.SetResult(true);
        }
        try
        {
            await CoBun.ViewStartup.OpenAsync(() => Task.FromException(new InvalidOperationException()),
                () => resets++, TimeSpan.Zero, CancellationToken.None);
            throw new Exception("Runtime error was suppressed");
        }
        catch (InvalidOperationException) { }
        if (resets != 2) throw new Exception("Retried on close or runtime error");
        Console.WriteLine("Verified bounded view startup, detached completion, cancellation and runtime failure.");
    }
}
