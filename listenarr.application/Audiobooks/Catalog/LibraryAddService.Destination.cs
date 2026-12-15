namespace Listenarr.Application.Audiobooks.Catalog;

public partial class LibraryAddService
{
    private async Task<LibraryAddOperationResult?> ResolveAndValidateDestinationAsync(
        Audiobook audiobook,
        AudibleBookMetadata metadata,
        LibraryAddOperationRequest request,
        CancellationToken cancellationToken)
    {
        var configuredRootFolders = await _rootFolderService.GetAllAsync();
        cancellationToken.ThrowIfCancellationRequested();
        var plan = await Listenarr.Application.Common.AudiobookDestinationPlanner.ResolveAsync(
            audiobook, request.DestinationPath, request.DestinationRoot,
            configuredRootFolders, _rootFolderService, _configurationService, _fileSystem, _fileNamingService, cancellationToken);
        if (plan.ErrorCode != null)
            return ValidationFailure(plan.ErrorCode, plan.ErrorMessage!, plan.RejectedPath);

        audiobook.BasePath = plan.BasePath;

        cancellationToken.ThrowIfCancellationRequested();
        var existingDestinationOwner = await FindExistingDestinationOwnerAsync(
            audiobook.BasePath!,
            configuredRootFolders,
            cancellationToken);
        if (existingDestinationOwner != null)
        {
            if (RepresentsSameDestinationAudiobook(
                    existingDestinationOwner,
                    audiobook))
            {
                // Repeating the same add against its already-committed destination is
                // idempotent. No filesystem mutation will occur, so relocation/mutation
                // blockers do not need to authorize that existing library location.
                return AlreadyExists(existingDestinationOwner);
            }

            return ValidationFailure(
                "destination_path_blocked",
                "Destination is already assigned to another audiobook in the library.",
                audiobook.BasePath);
        }

        var destinationBlockingReason = await _destinationMutationGuard.GetBlockingReasonAsync(
            audiobook.BasePath!,
            cancellationToken);
        return destinationBlockingReason == null
            ? null
            : ValidationFailure(
                "destination_path_blocked",
                destinationBlockingReason,
                audiobook.BasePath);
    }
}
