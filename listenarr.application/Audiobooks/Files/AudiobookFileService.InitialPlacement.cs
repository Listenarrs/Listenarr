using Listenarr.Domain.Common;

namespace Listenarr.Application.Audiobooks.Files
{
    public partial class AudiobookFileService
    {
        private async Task<BasePathRegistrationOutcome>
            EnsureAudiobookFileWithBasePathAsync(
                Audiobook audiobook,
                IAudiobookFileRegistrationLease registrationLease,
                string authoritativeBasePath,
                string? source,
                CancellationToken cancellationToken,
                bool allowScanRepair = false)
        {
            ArgumentNullException.ThrowIfNull(registrationLease);
            ArgumentException.ThrowIfNullOrWhiteSpace(authoritativeBasePath);
            var context = new AudiobookBasePathCommitContext
            {
                ExpectedBasePath = audiobook.BasePath,
                AllowScanRepair = allowScanRepair
            };
            var success = await EnsureAudiobookFileAsync(
                audiobook,
                registrationLease.PublicPath,
                registrationLease,
                FileUtils.NormalizeStoredPath(authoritativeBasePath),
                context,
                source,
                cancellationToken);
            return new BasePathRegistrationOutcome(
                success,
                success ? context.Mutation : null);
        }

        public async Task<bool> ClaimScannedFileWithInitialPlacementAsync(
            Audiobook audiobook,
            IAudiobookFileRegistrationLease registrationLease,
            string plannedBasePath,
            string source,
            CancellationToken cancellationToken = default)
        {
            if (!string.IsNullOrWhiteSpace(audiobook.BasePath))
                return false;
            var outcome = await EnsureAudiobookFileWithBasePathAsync(
                audiobook, registrationLease, plannedBasePath, source,
                cancellationToken, allowScanRepair: true);
            ApplyCommittedBasePath(audiobook, outcome.Mutation);
            return outcome.Success;
        }

    }
}
