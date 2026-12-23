
namespace Listenarr.Tests.Builders
{
    public class SeriesCatalogFetchResultBuilder
    {
        private readonly SeriesCatalogFetchResult _result = new();

        public SeriesCatalogFetchResultBuilder WithSeries(
            string name,
            string? asin = null,
            string? description = null,
            string? image = null)
        {
            _result.Series = new SeriesLookupItemBuilder()
                .WithName(name)
                .WithAsin(asin)
                .WithDescription(description)
                .WithImage(image)
                .Build();

            return this;
        }

        public SeriesCatalogFetchResultBuilder WithBook(AudibleSearchResult value)
        {
            _result.Books.Add(value);
            return this;
        }

        public SeriesCatalogFetchResult Build()
        {
            return _result;
        }
    }
}
