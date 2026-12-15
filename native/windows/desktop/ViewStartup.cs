using System;
using System.Threading;
using System.Threading.Tasks;

namespace CoBun
{
    // Only the uninitialized control may be replaced. Never navigate, launch a service
    // or repeat a user operation inside this retry boundary.
    internal static class ViewStartup
    {
        internal static async Task OpenAsync(Func<Task> initialize, Action replace,
            TimeSpan timeout, CancellationToken closed)
        {
            for (int attempt = 0; attempt < 2; attempt++)
            {
                closed.ThrowIfCancellationRequested();
                using (var deadline = CancellationTokenSource.CreateLinkedTokenSource(closed))
                {
                    var ready = initialize();
                    var timer = Task.Delay(timeout, deadline.Token);
                    await Task.WhenAny(ready, timer);
                    deadline.Cancel();
                    if (ready.IsCompleted)
                    {
                        await ready;
                        closed.ThrowIfCancellationRequested();
                        return;
                    }
                    // WebView2 initialization has no cancellation API. Disposal can fault
                    // the outstanding task after its replacement is already running.
                    _ = ObserveDetachedAsync(ready);
                    closed.ThrowIfCancellationRequested();
                    if (attempt == 1) throw new TimeoutException("WebView2 startup timed out");
                    replace();
                }
            }
        }

        private static async Task ObserveDetachedAsync(Task ready)
        {
            try { await ready.ConfigureAwait(false); }
            catch (Exception) { /* The detached control no longer owns the window. */ }
        }
    }
}
