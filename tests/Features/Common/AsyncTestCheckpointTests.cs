using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Common;

[Trait("Name", "AsyncTestCheckpointTests")]
[Trait("Category", "TestInfrastructure")]
public sealed class AsyncTestCheckpointTests : BaseTests
{
    private static TaskCompletionSource Signal() =>
        new(TaskCreationOptions.RunContinuationsAsynchronously);

    private static readonly TimeSpan Watchdog = TimeSpan.FromSeconds(60);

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
            "registration", Watchdog, () => "journal", () =>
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
    public async Task RunAsync_EarlyCompletionReportsCheckpointAndReleases()
    {
        var entered = Signal();
        var release = Signal();
        using var cancellation = new CancellationTokenSource();
        var failure = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            AsyncTestCheckpoint.RunAsync(entered.Task, release, Task.CompletedTask, cancellation,
                "registration", Watchdog, () => "journal", () => throw new InvalidOperationException("Unexpected verification")));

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
                "registration", Watchdog, () => "journal", () => throw new InvalidOperationException("Unexpected verification")));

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
                "registration", Watchdog, () => "journal", () => throw original));

        Assert.Same(original, failure);
        Assert.True(release.Task.IsCompletedSuccessfully);
        Assert.True(operation.Task.IsCanceled);
    }

    [Fact]
    public async Task RunAsync_StalledOperationReportsWatchdogAndCleanupFailure()
    {
        var entered = Signal();
        var release = Signal();
        var operation = Signal();
        using var cancellation = new CancellationTokenSource();
        try
        {
            var failure = await Assert.ThrowsAsync<AggregateException>(() =>
                AsyncTestCheckpoint.RunAsync(entered.Task, release, operation.Task, cancellation,
                    "registration", TimeSpan.Zero, () => "last journal state: TargetVerified", () => Task.CompletedTask));

            Assert.IsType<TimeoutException>(failure.InnerExceptions[0]);
            Assert.Contains("registration", failure.InnerExceptions[0].Message);
            Assert.Contains("TargetVerified", failure.InnerExceptions[0].Message);
            Assert.Contains(failure.InnerExceptions.Skip(1), exception => exception is TimeoutException);
            Assert.True(release.Task.IsCompletedSuccessfully);
            Assert.True(cancellation.IsCancellationRequested);
        }
        finally
        {
            operation.TrySetResult();
        }
    }
}
