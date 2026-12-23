namespace Listenarr.Tests.Builders
{
    public class AudiobookExternalIdentifierBuilder
    {
        private readonly AudiobookExternalIdentifier _identifier = new()
        {
            Type = AudiobookExternalIdentifierType.Asin,
            ValueRaw = "B0TESTASIN",
            ValueNormalized = "B0TESTASIN",
            Region = "us",
            IsPrimary = true,
            Source = AudiobookExternalIdentifierSource.Manual
        };

        public AudiobookExternalIdentifierBuilder WithAudiobookId(int value)
        {
            _identifier.AudiobookId = value;
            return this;
        }

        public AudiobookExternalIdentifierBuilder WithType(AudiobookExternalIdentifierType value)
        {
            _identifier.Type = value;
            return this;
        }

        public AudiobookExternalIdentifierBuilder WithValue(string value, string? normalized = null)
        {
            _identifier.ValueRaw = value;
            _identifier.ValueNormalized = normalized ?? value;
            return this;
        }

        public AudiobookExternalIdentifierBuilder WithRegion(string? value)
        {
            _identifier.Region = value;
            return this;
        }

        public AudiobookExternalIdentifierBuilder WithPrimary(bool value = true)
        {
            _identifier.IsPrimary = value;
            return this;
        }

        public AudiobookExternalIdentifierBuilder WithSource(AudiobookExternalIdentifierSource value)
        {
            _identifier.Source = value;
            return this;
        }

        public AudiobookExternalIdentifier Build()
        {
            return _identifier;
        }
    }
}
