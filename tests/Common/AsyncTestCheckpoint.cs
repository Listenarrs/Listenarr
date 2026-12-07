using System.Diagnostics;

namespace Listenarr.Tests.Common;

/// <summary>
/// Coordinates a test-controlled pause with a running operation. Time limits guard against hangs,
/// not slow but correct execution. Release and failure cleanup never depend on the pause being reached.
/// </summary>
internal static class AsyncTestCheckpoint
{
    public static async Task RunAsync(
        Task entered, TaskCompletionSource release, Task operation, CancellationTokenSource cancellation,
        string checkpoint, TimeSpan watchdog, Func<string> diagnostics, Func<Task> verify)
    {
        var elapsed = Stopwatch.StartNew();
        string Describe() =>
            $"Checkpoint '{checkpoint}', elapsed {elapsed.Elapsed.TotalSeconds:F1}s, "
            + $"entered={entered.Status}, operation={operation.Status}. {diagnostics()}";

        try
        {
            try
            {
                await Task.WhenAny(entered, operation).WaitAsync(watchdog);
            }
            catch (TimeoutException exception)
            {
                throw new TimeoutException($"Timed out waiting for {Describe()}", exception);
            }

            if (operation.IsCompleted)
            {
                try
                {
                    await operation;
                }
                catch (Exception exception)
                {
                    throw new InvalidOperationException($"Operation failed before {Describe()}", exception);
                }

                throw new InvalidOperationException($"Operation completed before {Describe()}");
            }

            await entered;
            await verify();
            release.TrySetResult();

            try
            {
                await operation.WaitAsync(watchdog);
            }
            catch (TimeoutException exception)
            {
                throw new TimeoutException($"Timed out completing operation after {Describe()}", exception);
            }
        }
        catch (Exception failure)
        {
            release.TrySetResult();
            var cleanupFailures = new List<Exception>();
            try
            {
                await cancellation.CancelAsync().WaitAsync(watchdog);
            }
            catch (Exception exception)
            {
                cleanupFailures.Add(exception);
            }

            try
            {
                await operation.WaitAsync(watchdog);
            }
            catch (OperationCanceledException) when (operation.IsCanceled && cancellation.IsCancellationRequested)
            {
                // Cancellation is expected during failure cleanup.
            }
            catch (Exception exception)
            {
                if (!ReferenceEquals(exception, failure) && !ReferenceEquals(exception, failure.InnerException))
                {
                    cleanupFailures.Add(exception);
                }
            }

            if (cleanupFailures.Count > 0)
            {
                cleanupFailures.Insert(0, failure);
                throw new AggregateException($"Checkpoint failed and cleanup did not complete normally. {Describe()}",
                    cleanupFailures);
            }

            throw;
        }
        finally
        {
            release.TrySetResult();
        }
    }
}
