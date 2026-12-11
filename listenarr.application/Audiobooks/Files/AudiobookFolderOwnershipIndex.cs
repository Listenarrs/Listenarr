using Listenarr.Domain.Common;

namespace Listenarr.Application.Audiobooks.Files;

/// <summary>
/// Read-only planning evidence for a single locked library operation. Never
/// retain this index across operations or use it to authorize execution.
/// Each path prefix needs at most two distinct owners to answer whether
/// someone other than the requested audiobook references that prefix.
/// </summary>
public sealed class AudiobookFolderOwnershipIndex(
    IReadOnlyCollection<AudiobookPathReferenceSnapshot> books,
    IReadOnlyCollection<AudiobookFilePathReferenceSnapshot> files)
{
    private readonly Dictionary<FileSystemPathSemantics, ReferenceIndex> _indexes = [];

    public bool IsExclusive(int audiobookId, string folder, FileSystemPathSemantics semantics,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!FileSystemPathIdentity.TryDetectAbsoluteSyntaxForHost(folder, out var syntax)
            || semantics.Syntax != syntax)
            return false;
        if (!_indexes.TryGetValue(semantics, out var index))
        {
            index = new ReferenceIndex(semantics);
            var owners = books.ToDictionary(book => book.AudiobookId);
            foreach (var book in books)
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (!string.IsNullOrWhiteSpace(book.BasePath))
                {
                    if (FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
                            book.BasePath, out var path, out _))
                        index.Add(path, book.AudiobookId, isBasePath: true);
                    else
                        index.AddUnresolved(book.AudiobookId);
                }
                if (!string.IsNullOrWhiteSpace(book.FilePath))
                    AddFile(index, book, book.FilePath, semantics);
            }
            foreach (var file in files)
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (file.Path == null)
                    continue;
                if (owners.TryGetValue(file.AudiobookId, out var owner))
                    AddFile(index, owner, file.Path, semantics);
                else
                    index.AddUnresolved(file.AudiobookId);
            }
            _indexes.Add(semantics, index);
        }
        return index.IsExclusive(audiobookId, FileSystemPathIdentity.Canonicalize(folder, semantics.Syntax));
    }

    private static void AddFile(ReferenceIndex index, AudiobookPathReferenceSnapshot owner,
        string path, FileSystemPathSemantics semantics)
    {
        if (AudiobookExclusiveFolderReference.TryResolveStoredFilePath(owner.BasePath, path, semantics, out var resolved))
            index.Add(resolved, owner.AudiobookId, isBasePath: false);
        else
            index.AddUnresolved(owner.AudiobookId);
    }

    private sealed class ReferenceIndex(FileSystemPathSemantics semantics)
    {
        private readonly Dictionary<string, Owners> _basePaths = new(semantics.Comparer);
        private readonly Dictionary<string, Owners> _containedReferences = new(semantics.Comparer);
        private Owners _unresolved;

        public void AddUnresolved(int id) => _unresolved = _unresolved.Add(id);

        public void Add(string path, int id, bool isBasePath)
        {
            var canonical = FileSystemPathIdentity.Canonicalize(path, semantics.Syntax);
            if (isBasePath)
                AddOwner(_basePaths, canonical, id);
            foreach (var ancestor in EnumerateSelfAndParents(canonical))
                AddOwner(_containedReferences, ancestor, id);
        }

        public bool IsExclusive(int id, string folder) =>
            !_unresolved.HasOther(id)
            && !_containedReferences.GetValueOrDefault(folder).HasOther(id)
            && !EnumerateSelfAndParents(folder).Any(parent => _basePaths.GetValueOrDefault(parent).HasOther(id));

        private IEnumerable<string> EnumerateSelfAndParents(string path)
        {
            // Follow the identity model's lexical separators, not the native
            // Path API (which may normalize legacy spellings differently).
            var separator = semantics.Syntax == FileSystemPathSyntax.Windows ? '\\' : '/';
            var rootLength = 1;
            if (semantics.Syntax == FileSystemPathSyntax.Windows)
            {
                if (path.StartsWith("\\\\", StringComparison.Ordinal))
                {
                    var serverEnd = path.IndexOf(separator, 2);
                    var shareEnd = path.IndexOf(separator, serverEnd + 1);
                    rootLength = shareEnd < 0 ? path.Length : shareEnd;
                }
                else
                    rootLength = 3; // C:\\
            }
            var current = path;
            while (true)
            {
                yield return current;
                if (current.Length <= rootLength)
                    yield break;
                current = current[..Math.Max(rootLength, current.LastIndexOf(separator))];
            }
        }

        private static void AddOwner(Dictionary<string, Owners> map, string key, int id) =>
            map[key] = map.GetValueOrDefault(key).Add(id);
    }

    private readonly record struct Owners(int? First = null, int? Second = null)
    {
        public Owners Add(int id) => First == null ? new(id)
            : First == id || Second != null ? this : new(First, id);
        public bool HasOther(int id) => (First.HasValue && First.Value != id)
            || (Second.HasValue && Second.Value != id);
    }
}
