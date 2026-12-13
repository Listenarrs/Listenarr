/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */
using System.Threading.Channels;
using Listenarr.Tests.Common;
using Microsoft.AspNetCore.SignalR;

namespace Listenarr.Tests.Features.Infrastructure.Library.Scanning;

// The timer that announces expiries is one loop for the life of the process: a purge that fails once must
// not leave the pages without Expired events until the next restart
[Trait("Name", "UnmatchedScanBackgroundServiceExpiryLoopTests")]
[Trait("Category", "BackgroundWorkers")]
public sealed class UnmatchedScanBackgroundServiceExpiryLoopTests : BaseTests
{
    private static readonly TimeSpan WaitLimit = TimeSpan.FromSeconds(5);

    [Fact]
    public async Task ExecuteAsync_APurgeThatThrowsOnce_IsLogged_AndTheTimerWaitsAgain()
    {
        var purgeFailure = new InvalidOperationException("purge failed");
        var secondWait = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var waits = 0;
        var queue = new Mock<IUnmatchedScanQueueService>();
        queue.SetupGet(candidate => candidate.Reader).Returns(Channel.CreateUnbounded<UnmatchedScanJob>().Reader);
        queue.SetupGet(candidate => candidate.Stopped).Returns(Channel.CreateUnbounded<UnmatchedScanJob>().Reader);
        queue.SetupGet(candidate => candidate.Changes).Returns(Channel.CreateUnbounded<UnmatchedScanJobChange>().Reader);
        queue.Setup(candidate => candidate.PurgeWhenDueAsync(It.IsAny<CancellationToken>()))
            .Returns<CancellationToken>(async stoppingToken =>
            {
                if (Interlocked.Increment(ref waits) == 1) throw purgeFailure;
                secondWait.TrySetResult();
                await Task.Delay(Timeout.Infinite, stoppingToken);
            });
        var logger = new CapturingLogger();
        var service = new UnmatchedScanBackgroundService(
            queue.Object,
            new Mock<IUnmatchedScanProcessor>().Object,
            TestLibraryFilesystemReadiness.Ready(),
            logger,
            new Mock<IHubContext<SettingsHub>>().Object,
            new Mock<IAppMetricsService>().Object);

        await service.StartAsync(CancellationToken.None);
        try
        {
            await secondWait.Task.WaitAsync(WaitLimit);
        }
        finally
        {
            await service.StopAsync(CancellationToken.None);
        }

        Assert.Contains(logger.Errors, error => ReferenceEquals(error, purgeFailure));
    }

    private sealed class CapturingLogger : ILogger<UnmatchedScanBackgroundService>
    {
        private readonly List<Exception> _errors = [];

        public IReadOnlyList<Exception> Errors
        {
            get
            {
                lock (_errors) return _errors.ToList();
            }
        }

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(
            LogLevel logLevel,
            EventId eventId,
            TState state,
            Exception? exception,
            Func<TState, Exception?, string> formatter)
        {
            if (logLevel < LogLevel.Error || exception == null) return;
            lock (_errors) _errors.Add(exception);
        }
    }
}
