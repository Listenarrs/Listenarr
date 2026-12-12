# Public library-add benchmark

This development harness uses isolated temporary SQLite databases and the existing test composition. It explicitly uses the real destination guard, repositories, atomic add commit store and filesystem mutation coordinator. External enrichment is absent because requests contain no provider identifiers, authors or images. Production composition is validated separately by ProductionCompositionValidationTests.

Run the candidate from the repository root:

```powershell
dotnet run --project tools/library-add-benchmark/LibraryAddBenchmark.csproj -c Release -- candidate
```

To compare an unchanged checkout, build the same harness against that checkout's test project. Use separate output folders so the two revisions' assemblies cannot be mixed:

```powershell
dotnet build tools/library-add-benchmark/LibraryAddBenchmark.csproj -c Release -o .tmp/add-baseline -p:BenchmarkRepository=C:/path/to/unchanged/Listenarr
dotnet .tmp/add-baseline/LibraryAddBenchmark.dll baseline
dotnet build tools/library-add-benchmark/LibraryAddBenchmark.csproj -c Release -o .tmp/add-candidate
dotnet .tmp/add-candidate/LibraryAddBenchmark.dll candidate
```

The fixture seeds 100, 1,000 and 10,000 books with 4 KiB descriptions and metadata lists, plus one existing destination owner. Each size exercises explicit paths, generated paths with an explicit root, generated paths with the default root, identical retries and destination conflicts. Each mode has three warmups and 30 measured operations. Successful sample additions and their test history rows are deleted outside the measured interval to keep the catalog size stable. No production database or existing library is accessed.

The BENCHMARK_JSON output records each sample's SQL, managed allocation, total service duration and exclusive-lock hold/wait duration. SQL is captured across the real EF contexts. The measured coordinator delegates to the production coordinator; requests are sequential, so lock wait is uncontended. Retries/conflicts can return during preflight and have no lock sample.

Run on an otherwise idle machine when interpreting latency. Compare both run orders and repeat when environmental variability is material. Results from sequential baseline/candidate runs during other validation are exploratory timings; query counts and managed allocations are stronger evidence. These warm synthetic fixtures do not establish cold-start, network-enrichment or concurrent-throughput guarantees.
