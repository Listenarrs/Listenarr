namespace Listenarr.Tests.Builders
{
    public class AudibleBookMetadataBuilder
    {
        private readonly AudibleBookMetadata _metadata = new()
        {
            Title = "Test Audiobook"
        };

        public AudibleBookMetadataBuilder WithTitle(string? value)
        {
            _metadata.Title = value;
            return this;
        }

        public AudibleBookMetadataBuilder WithSubtitle(string? value)
        {
            _metadata.Subtitle = value;
            return this;
        }

        public AudibleBookMetadataBuilder WithAsin(string? value)
        {
            _metadata.Asin = value;
            return this;
        }

        public AudibleBookMetadataBuilder WithAuthor(string? value)
        {
            _metadata.Author = value;
            return this;
        }

        public AudibleBookMetadataBuilder WithAuthors(params string[] values)
        {
            _metadata.Authors = values.ToList();
            return this;
        }

        public AudibleBookMetadataBuilder WithAuthors(IEnumerable<string> values)
        {
            _metadata.Authors = values.ToList();
            return this;
        }

        public AudibleBookMetadataBuilder WithoutAuthors()
        {
            _metadata.Authors = null;
            return this;
        }

        public AudibleBookMetadataBuilder WithImageUrl(string? value)
        {
            _metadata.ImageUrl = value;
            return this;
        }

        public AudibleBookMetadataBuilder WithRegion(string? value)
        {
            _metadata.Region = value;
            return this;
        }

        public AudibleBookMetadataBuilder WithSource(string? value)
        {
            _metadata.Source = value;
            return this;
        }

        public AudibleBookMetadataBuilder WithSeries(string? value, string? number = null)
        {
            _metadata.Series = value;
            _metadata.SeriesNumber = number;
            return this;
        }

        public AudibleBookMetadataBuilder WithDescription(string? value)
        {
            _metadata.Description = value;
            return this;
        }

        public AudibleBookMetadataBuilder WithPublisher(string? value)
        {
            _metadata.Publisher = value;
            return this;
        }

        public AudibleBookMetadataBuilder WithIsbn(string value)
        {
            _metadata.Isbn.Add(value);
            return this;
        }

        public AudibleBookMetadataBuilder WithNarrator(string? value)
        {
            _metadata.Narrator = value;
            return this;
        }

        public AudibleBookMetadataBuilder WithNarrators(params string[] values)
        {
            _metadata.Narrators = values.ToList();
            return this;
        }

        public AudibleBookMetadataBuilder WithLanguage(string? value)
        {
            _metadata.Language = value;
            return this;
        }

        public AudibleBookMetadataBuilder WithRuntime(int? value)
        {
            _metadata.Runtime = value;
            return this;
        }

        public AudibleBookMetadataBuilder WithEdition(string? value)
        {
            _metadata.Edition = value;
            return this;
        }

        public AudibleBookMetadataBuilder WithVersion(string? value)
        {
            _metadata.Version = value;
            return this;
        }

        public AudibleBookMetadataBuilder WithOpenLibraryId(string? value)
        {
            _metadata.OpenLibraryId = value;
            return this;
        }

        public AudibleBookMetadataBuilder WithGenres(params string[] values)
        {
            _metadata.Genres = values.ToList();
            return this;
        }

        public AudibleBookMetadata Build()
        {
            return _metadata;
        }
    }
}
