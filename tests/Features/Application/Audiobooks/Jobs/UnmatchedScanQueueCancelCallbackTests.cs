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
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Application.Audiobooks.Jobs
{
    // A cancel or a fail runs the callbacks registered on the job's token (the scan's linked token, the kill
    // of a probe process): they run off the request's stack, so what they do or wait for never holds up the
    // queue's gate and locks, and a callback that throws can't turn a stop that happened into an error
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanQueueCancelCallbackTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueCancelCallbackTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";
        private static readonly TimeSpan WaitLimit = TimeSpan.FromSeconds(5);

        public enum StopKind { Cancel, Fail }

        // A callback that asks the queue from another thread and waits for the answer is what a scan
        // callback that touches the queue would do: it needs the gate the stop must not be holding
        [Theory]
        [InlineData(StopKind.Cancel)]
        [InlineData(StopKind.Fail)]
        public async Task Stop_ACallbackThatWaitsForAQueueReader_DoesNotWaitOnTheStopsLocks(StopKind stop)
        {
            var queue = CreateQueue(new CapturingLogger());
            var jobExternalId = Guid.NewGuid();
            await queue.EnqueueJobIdAsync(RootFolderPath, jobExternalId);
            Assert.True(queue.TryFindJob(jobExternalId, out var job));
            var readerAnswered = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            using var registration = job!.CancellationToken.Register(() =>
                readerAnswered.TrySetResult(
                    Task.Run(() => queue.ListJobs()).Wait(WaitLimit)));

            StopWith(queue, stop, jobExternalId);

            Assert.True(await readerAnswered.Task.WaitAsync(WaitLimit));
        }

        [Theory]
        [InlineData(StopKind.Cancel, UnmatchedScanStatus.Canceled)]
        [InlineData(StopKind.Fail, UnmatchedScanStatus.Failed)]
        public async Task Stop_ACallbackThatThrows_StillAnnouncesTheStop_AndLogsTheError(StopKind stop, string status)
        {
            var logger = new CapturingLogger();
            var queue = CreateQueue(logger);
            var jobExternalId = Guid.NewGuid();
            var jobId = await queue.EnqueueJobIdAsync(RootFolderPath, jobExternalId);
            Assert.True(queue.TryFindJob(jobExternalId, out var job));
            var failure = new NotSupportedException("kill failed");
            using var registration = job!.CancellationToken.Register(() => throw failure);

            var answer = StopWith(queue, stop, jobExternalId);

            Assert.Equal(status, answer);
            Assert.True(queue.TryReadStopped(out var announced));
            Assert.Equal(jobId, announced!.Id);
            Assert.False(queue.TryReadStopped(out _));
            var logged = await logger.FirstError.WaitAsync(WaitLimit);
            Assert.Contains(failure, logged.Exception!.Flatten().InnerExceptions);
            Assert.Contains(jobId.ToString(), logged.Message);
        }

        private static string StopWith(UnmatchedScanQueueService queue, StopKind stop, Guid jobExternalId) =>
            stop == StopKind.Cancel
                ? queue.Cancel(jobExternalId)
                : queue.Fail(jobExternalId, UnmatchedScanFailureReason.StartUnanswered);

        private static UnmatchedScanQueueService CreateQueue(ILogger<UnmatchedScanQueueService> logger) =>
            UnmatchedScanQueueEvents.CreateObserved(logger, new Mock<IFileSystemSemanticsResolver>().Object);

        private sealed record LoggedError(AggregateException Exception, string Message);

        private sealed class CapturingLogger : ILogger<UnmatchedScanQueueService>
        {
            private readonly TaskCompletionSource<LoggedError> _firstError =
                new(TaskCreationOptions.RunContinuationsAsynchronously);

            public Task<LoggedError> FirstError => _firstError.Task;

            public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

            public bool IsEnabled(LogLevel logLevel) => true;

            public void Log<TState>(
                LogLevel logLevel,
                EventId eventId,
                TState state,
                Exception? exception,
                Func<TState, Exception?, string> formatter)
            {
                if (logLevel >= LogLevel.Error && exception is AggregateException aggregate)
                    _firstError.TrySetResult(new LoggedError(aggregate, formatter(state, exception)));
            }
        }
    }
}
