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
        string checkpoint, TimeSpan watchdog, Func<string> diagnostics, Func<CancellationToken, Task> verify)
    {
        var verificationCancellation = new CancellationTokenSource();
        Task verification = Task.CompletedTask;
        Task verificationCancellationTask = Task.CompletedTask;
        var elapsed = Stopwatch.StartNew();
        string Describe() =>
            $"Checkpoint '{checkpoint}', elapsed {elapsed.Elapsed.TotalSeconds:F1}s, "
            + $"entered={entered.Status}, operation={operation.Status}, verification={verification.Status}. {diagnostics()}";

        InvalidOperationException PrematureOperation() =>
            operation.IsFaulted
                ? new InvalidOperationException($"Operation failed before release of {Describe()}",
                    operation.Exception!.InnerExceptions[0])
                : operation.IsCanceled
                    ? new InvalidOperationException($"Operation failed before release of {Describe()}",
                        new TaskCanceledException(operation))
                    : new InvalidOperationException($"Operation completed before release of {Describe()}");

        try
        {
            await WaitForCompletionAsync(Task.WhenAny(entered, operation), watchdog,
                () => $"Timed out waiting for {Describe()}");
            if (operation.IsCompleted)
            {
                throw PrematureOperation();
            }

            await entered;
            // Even synchronous work before the callback's first await must be covered by the watchdog.
            var verificationToken = verificationCancellation.Token;
            verification = Task.Run(() => verify(verificationToken), verificationToken);
            await WaitForCompletionAsync(Task.WhenAny(verification, operation), watchdog,
                () => $"Timed out verifying {Describe()}");
            if (verification.IsCompleted)
            {
                await verification;
            }

            if (operation.IsCompleted)
            {
                throw PrematureOperation();
            }

            release.TrySetResult();
            await WaitForCompletionAsync(operation, watchdog,
                () => $"Timed out completing operation after {Describe()}");
            await operation;
        }
        catch (Exception failure)
        {
            // CancelAsync requests cancellation synchronously but runs callbacks asynchronously.
            // Request cancellation before opening the gate; do not await callbacks that may need the gate.
            var operationCancellation = cancellation.CancelAsync();
            verificationCancellationTask = verificationCancellation.CancelAsync();
            release.TrySetResult();

            var failures = await Task.WhenAll(
                CollectFailureAsync(operationCancellation, watchdog, "operation cancellation callbacks", false),
                CollectFailureAsync(verificationCancellationTask, watchdog, "verification cancellation callbacks", false),
                CollectFailureAsync(operation, watchdog, "operation", cancellation.IsCancellationRequested),
                CollectFailureAsync(verification, watchdog, "verification", verificationCancellation.IsCancellationRequested));
            var cleanupFailures = failures.SelectMany(exceptions => exceptions)
                .Where(exception => !ReferenceEquals(exception, failure)
                    && !ReferenceEquals(exception, failure.InnerException))
                .ToList();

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
            // A timed-out callback may still be using its token. Do not dispose its source
            // concurrently with that callback or its cancellation registrations.
            if (verification.IsCompleted && verificationCancellationTask.IsCompleted)
            {
                verificationCancellation.Dispose();
            }
            else
            {
                _ = Task.WhenAll(verification, verificationCancellationTask).ContinueWith(completed =>
                {
                    _ = completed.Exception;
                    verificationCancellation.Dispose();
                }, CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
            }
        }
    }

    private static async Task WaitForCompletionAsync(Task task, TimeSpan watchdog, Func<string> timeoutMessage)
    {
        try
        {
            // Wait for completion without propagating the underlying task's fault. A task that itself
            // throws TimeoutException must not be mistaken for an expired watchdog.
            await Task.WhenAny(task).WaitAsync(watchdog);
        }
        catch (TimeoutException exception)
        {
            throw new TimeoutException(timeoutMessage(), exception);
        }
    }

    private static async Task<Exception[]> CollectFailureAsync(
        Task task, TimeSpan watchdog, string phase, bool cancellationExpected)
    {
        try
        {
            await WaitForCompletionAsync(task, watchdog, () => $"Timed out draining {phase} during checkpoint cleanup.");
        }
        catch (TimeoutException exception)
        {
            // A non-cooperative task cannot be forcibly stopped. Observe any later fault and report the hang.
            _ = task.ContinueWith(completed => { _ = completed.Exception; }, CancellationToken.None,
                TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
            return [exception];
        }

        if (task.IsFaulted)
        {
            return task.Exception!.InnerExceptions.ToArray();
        }

        return task.IsCanceled && !cancellationExpected ? [new TaskCanceledException(task)] : [];
    }
}
