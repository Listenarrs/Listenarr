namespace Listenarr.Tests.Builders
{
    public class SeriesLookupItemBuilder
    {
        private readonly SeriesLookupItem _series = new()
        {
            Asin = "B0SERIES",
            Name = "Test Series",
            Region = "us"
        };

        public SeriesLookupItemBuilder WithAsin(string? value)
        {
            _series.Asin = value;
            return this;
        }

        public SeriesLookupItemBuilder WithName(string value)
        {
            _series.Name = value;
            return this;
        }

        public SeriesLookupItemBuilder WithRegion(string value)
        {
            _series.Region = value;
            return this;
        }

        public SeriesLookupItemBuilder WithImage(string? value)
        {
            _series.Image = value;
            return this;
        }

        public SeriesLookupItemBuilder WithDescription(string? value)
        {
            _series.Description = value;
            return this;
        }

        public SeriesLookupItemBuilder WithPosition(string? value)
        {
            _series.Position = value;
            return this;
        }

        public SeriesLookupItem Build()
        {
            return _series;
        }
    }
}
