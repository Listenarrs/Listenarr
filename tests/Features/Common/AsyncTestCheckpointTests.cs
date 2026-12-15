using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Common;

[Trait("Name", "AsyncTestCheckpointTests")]
[Trait("Category", "TestInfrastructure")]
public sealed class AsyncTestCheckpointTests : BaseTests
{
    private static TaskCompletionSource Signal() =>
        new(TaskCreationOptions.RunContinuationsAsynchronously);

    private static readonly TimeSpan Watchdog = TimeSpan.FromSeconds(60);

    // Deliberately stalled tests must also be able to fail if the coordinator's watchdog regresses.
    private static Task RunGuardedAsync(Func<Task> run) => Task.Run(run).WaitAsync(Watchdog);

    [Fact]
    public async Task RunAsync_VerifiesBeforeReleaseAndDrainsOperation()
    {
        var entered = Signal();
        var release = Signal();
        using var cancellation = new CancellationTokenSource();
        async Task OperationAsync()
        {
            entered.SetResult();
            await release.Task;
        }

        var operation = OperationAsync();
        var verified = false;
        await AsyncTestCheckpoint.RunAsync(entered.Task, release, operation, cancellation,
            "registration", Watchdog, () => "journal", _ =>
            {
                Assert.False(release.Task.IsCompleted);
                Assert.False(operation.IsCompleted);
                verified = true;
                return Task.CompletedTask;
            });

        Assert.True(verified);
        Assert.True(operation.IsCompletedSuccessfully);
        Assert.False(cancellation.IsCancellationRequested);
    }

    [Fact]
    public async Task RunAsync_CoordinatesOperationThatBlocksBeforeReturningItsTask()
    {
        var entered = Signal();
        var release = Signal();
        using var cancellation = new CancellationTokenSource();
        var token = cancellation.Token;
        Task OperationAsync()
        {
            entered.TrySetResult();
            release.Task.GetAwaiter().GetResult();
            return Task.CompletedTask;
        }

        var operation = Task.Run(OperationAsync, token);
        try
        {
            await RunGuardedAsync(() => AsyncTestCheckpoint.RunAsync(
                entered.Task, release, operation, cancellation,
                "registration", Watchdog, () => "journal", _ =>
                {
                    Assert.False(operation.IsCompleted);
                    Assert.False(release.Task.IsCompleted);
                    return Task.CompletedTask;
                }));

            Assert.True(operation.IsCompletedSuccessfully);
        }
        finally
        {
            release.TrySetResult();
            await operation.WaitAsync(Watchdog);
        }
    }

    [Fact]
    public async Task RunAsync_EarlyCompletionReportsCheckpointAndReleases()
    {
        var entered = Signal();
        var release = Signal();
        using var cancellation = new CancellationTokenSource();
        var failure = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            AsyncTestCheckpoint.RunAsync(entered.Task, release, Task.CompletedTask, cancellation,
                "registration", Watchdog, () => "journal", _ => throw new InvalidOperationException("Unexpected verification")));

        Assert.Contains("Operation completed before", failure.Message);
        Assert.Contains("registration", failure.Message);
        Assert.True(release.Task.IsCompletedSuccessfully);
    }

    [Fact]
    public async Task RunAsync_EarlyFaultPreservesOperationException()
    {
        var entered = Signal();
        var release = Signal();
        using var cancellation = new CancellationTokenSource();
        var original = new IOException("import failure");
        var failure = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            AsyncTestCheckpoint.RunAsync(entered.Task, release, Task.FromException(original), cancellation,
                "registration", Watchdog, () => "journal", _ => throw new InvalidOperationException("Unexpected verification")));

        Assert.Same(original, failure.InnerException);
        Assert.True(release.Task.IsCompletedSuccessfully);
    }

    [Fact]
    public async Task RunAsync_VerificationFailureCancelsAndPreservesOriginal()
    {
        var entered = Signal();
        var release = Signal();
        using var cancellation = new CancellationTokenSource();
        var operation = Signal();
        using var registration = cancellation.Token.Register(() => operation.TrySetCanceled(cancellation.Token));
        entered.SetResult();
        var original = new InvalidOperationException("verification failed");
        var failure = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            AsyncTestCheckpoint.RunAsync(entered.Task, release, operation.Task, cancellation,
                "registration", Watchdog, () => "journal", _ => throw original));

        Assert.Same(original, failure);
        Assert.True(release.Task.IsCompletedSuccessfully);
        Assert.True(operation.Task.IsCanceled);
    }

    [Fact]
    public async Task RunAsync_MissingCheckpointReportsWatchdogAndCleanupFailure()
    {
        var entered = Signal();
        var release = Signal();
        var operation = Signal();
        using var cancellation = new CancellationTokenSource();
        try
        {
            var failure = await Assert.ThrowsAsync<AggregateException>(() =>
                RunGuardedAsync(() => AsyncTestCheckpoint.RunAsync(entered.Task, release, operation.Task, cancellation,
                    "registration", TimeSpan.Zero, () => "last journal state: TargetVerified", _ => Task.CompletedTask)));

            Assert.IsType<TimeoutException>(failure.InnerExceptions[0]);
            Assert.Contains("Timed out waiting for", failure.InnerExceptions[0].Message);
            Assert.Contains("registration", failure.InnerExceptions[0].Message);
            Assert.Contains("TargetVerified", failure.InnerExceptions[0].Message);
            Assert.Contains(failure.InnerExceptions.Skip(1),
                exception => exception is TimeoutException && exception.Message.Contains("draining operation during"));
            Assert.True(release.Task.IsCompletedSuccessfully);
            Assert.True(cancellation.IsCancellationRequested);
        }
        finally
        {
            release.TrySetResult();
            operation.TrySetResult();
        }
    }

    [Fact]
    public async Task RunAsync_StalledOperationAfterReleaseReportsCompletionWatchdog()
    {
        var entered = Signal();
        var release = Signal();
        var operation = Signal();
        var verified = Signal();
        using var cancellation = new CancellationTokenSource();
        var token = cancellation.Token;
        using var registration = token.Register(() => operation.TrySetCanceled(token));
        entered.SetResult();

        try
        {
            var failure = await Assert.ThrowsAsync<TimeoutException>(() =>
                RunGuardedAsync(() => AsyncTestCheckpoint.RunAsync(entered.Task, release, operation.Task, cancellation,
                    "registration", TimeSpan.FromSeconds(5), () => "journal", _ =>
                    {
                        Assert.False(release.Task.IsCompleted);
                        verified.TrySetResult();
                        return Task.CompletedTask;
                    })));

            Assert.Contains("Timed out completing operation after", failure.Message);
            Assert.True(verified.Task.IsCompletedSuccessfully);
            Assert.True(release.Task.IsCompletedSuccessfully);
            Assert.True(operation.Task.IsCanceled);
        }
        finally
        {
            release.TrySetResult();
            operation.TrySetResult();
        }
    }

    [Fact]
    public async Task RunAsync_StalledVerificationCancelsAndDrainsBothTasks()
    {
        var entered = Signal();
        var release = Signal();
        using var cancellation = new CancellationTokenSource();
        var verificationExited = Signal();
        var rescue = Signal();
        entered.SetResult();
        try
        {
            var failure = await Assert.ThrowsAsync<TimeoutException>(() =>
                RunGuardedAsync(() => AsyncTestCheckpoint.RunAsync(entered.Task, release, release.Task, cancellation,
                    "registration", TimeSpan.FromSeconds(5), () => "journal", async token =>
                    {
                        try
                        {
                            await rescue.Task.WaitAsync(token);
                        }
                        finally
                        {
                            verificationExited.TrySetResult();
                        }
                    })));

            Assert.Contains("Timed out verifying", failure.Message);
            Assert.True(verificationExited.Task.IsCompletedSuccessfully);
            Assert.True(release.Task.IsCompletedSuccessfully);
            Assert.True(cancellation.IsCancellationRequested);
        }
        finally
        {
            rescue.TrySetResult();
            release.TrySetResult();
        }
    }

    [Fact]
    public async Task RunAsync_RequestsCancellationBeforeReleaseWithoutWaitingForCallbacks()
    {
        var entered = Signal();
        // Use synchronous continuations to observe the cancellation state at the instant of release.
        var release = new TaskCompletionSource();
        using var cancellation = new CancellationTokenSource();
        using var registration = cancellation.Token.Register(() => release.Task.GetAwaiter().GetResult());
        var operation = release.Task.ContinueWith(_ => Assert.True(cancellation.IsCancellationRequested),
            CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
        entered.SetResult();
        var original = new IOException("verification failed");

        try
        {
            var failure = await Assert.ThrowsAsync<IOException>(() =>
                RunGuardedAsync(() => AsyncTestCheckpoint.RunAsync(entered.Task, release, operation, cancellation,
                    "registration", Watchdog, () => "journal", _ => throw original)));

            Assert.Same(original, failure);
            Assert.True(operation.IsCompletedSuccessfully);
        }
        finally
        {
            release.TrySetResult();
        }
    }

    [Fact]
    public async Task RunAsync_PreservesVerificationAndOperationFaults()
    {
        var entered = Signal();
        var release = Signal();
        using var cancellation = new CancellationTokenSource();
        var original = new InvalidOperationException("verification failed");
        var operationFailure = new IOException("import failed during cleanup");
        async Task OperationAsync()
        {
            await release.Task;
            throw operationFailure;
        }

        entered.SetResult();
        var failure = await Assert.ThrowsAsync<AggregateException>(() =>
            AsyncTestCheckpoint.RunAsync(entered.Task, release, OperationAsync(), cancellation,
                "registration", Watchdog, () => "journal", _ => throw original));

        Assert.Equal(2, failure.InnerExceptions.Count);
        Assert.Same(original, failure.InnerExceptions[0]);
        Assert.Same(operationFailure, failure.InnerExceptions[1]);
    }

    [Fact]
    public async Task RunAsync_OperationTimeoutExceptionIsNotAWatchdogTimeout()
    {
        var entered = Signal();
        var release = Signal();
        using var cancellation = new CancellationTokenSource();
        var original = new TimeoutException("import's own timeout");
        async Task OperationAsync()
        {
            await release.Task;
            throw original;
        }

        entered.SetResult();
        var failure = await Assert.ThrowsAsync<TimeoutException>(() =>
            AsyncTestCheckpoint.RunAsync(entered.Task, release, OperationAsync(), cancellation,
                "registration", Watchdog, () => "journal", _ => Task.CompletedTask));

        Assert.Same(original, failure);
    }

    [Fact]
    public async Task RunAsync_OperationFaultDuringVerificationCancelsAndDrainsVerification()
    {
        var entered = Signal();
        var release = Signal();
        var operation = Signal();
        var verificationExited = Signal();
        var rescue = Signal();
        using var cancellation = new CancellationTokenSource();
        var original = new IOException("import failed while verifying");
        entered.SetResult();

        try
        {
            var failure = await Assert.ThrowsAsync<InvalidOperationException>(() =>
                RunGuardedAsync(() => AsyncTestCheckpoint.RunAsync(entered.Task, release, operation.Task, cancellation,
                    "registration", Watchdog, () => "journal", async token =>
                    {
                        try
                        {
                            operation.TrySetException(original);
                            await rescue.Task.WaitAsync(token);
                        }
                        finally
                        {
                            verificationExited.TrySetResult();
                        }
                    })));

            Assert.Same(original, failure.InnerException);
            Assert.True(verificationExited.Task.IsCompletedSuccessfully);
            Assert.True(release.Task.IsCompletedSuccessfully);
        }
        finally
        {
            rescue.TrySetResult();
            release.TrySetResult();
        }
    }

    [Fact]
    public async Task RunAsync_PreservesCancellationCallbackFault()
    {
        var entered = Signal();
        var release = Signal();
        using var cancellation = new CancellationTokenSource();
        var original = new IOException("verification failed");
        var callbackFailure = new InvalidOperationException("cancellation callback failed");
        using var registration = cancellation.Token.Register(() => throw callbackFailure);
        entered.SetResult();

        var failure = await Assert.ThrowsAsync<AggregateException>(() =>
            AsyncTestCheckpoint.RunAsync(entered.Task, release, release.Task, cancellation,
                "registration", Watchdog, () => "journal", _ => throw original));

        Assert.Same(original, failure.InnerExceptions[0]);
        Assert.Contains(callbackFailure, failure.Flatten().InnerExceptions);
        Assert.True(release.Task.IsCompletedSuccessfully);
    }

    [Fact]
    public async Task RunAsync_StalledSynchronousVerificationReportsBoundedCleanup()
    {
        var entered = Signal();
        var release = Signal();
        var verificationEntered = Signal();
        var verificationExited = Signal();
        var verificationUsedToken = Signal();
        var blocker = Signal();
        using var cancellation = new CancellationTokenSource();
        entered.SetResult();

        try
        {
            var failure = await Assert.ThrowsAsync<AggregateException>(() =>
                RunGuardedAsync(() => AsyncTestCheckpoint.RunAsync(entered.Task, release, release.Task, cancellation,
                    "registration", TimeSpan.FromSeconds(5), () => "journal", token =>
                    {
                        verificationEntered.TrySetResult();
                        try
                        {
                            blocker.Task.GetAwaiter().GetResult();
                            // Unlike Register, WaitHandle throws if the source has already been disposed.
                            // Prove this late access succeeds instead of merely observing callback exit.
                            Assert.True(token.WaitHandle.WaitOne(0));
                            verificationUsedToken.TrySetResult();
                            return Task.CompletedTask;
                        }
                        finally
                        {
                            verificationExited.TrySetResult();
                        }
                    })));

            Assert.True(verificationEntered.Task.IsCompletedSuccessfully);
            Assert.Contains("Timed out verifying", failure.InnerExceptions[0].Message);
            Assert.Contains(failure.InnerExceptions.Skip(1),
                exception => exception is TimeoutException && exception.Message.Contains("draining verification"));
            Assert.True(release.Task.IsCompletedSuccessfully);
        }
        finally
        {
            blocker.TrySetResult();
            release.TrySetResult();
            if (verificationEntered.Task.IsCompletedSuccessfully)
            {
                await verificationExited.Task.WaitAsync(Watchdog);
            }
        }

        Assert.True(verificationUsedToken.Task.IsCompletedSuccessfully);
    }
}
