# Replay an Azure LLM serving trace

This example compares two admission policies on eight consecutive requests from the Azure LLM inference trace's code workload. Azure supplies invocation timestamps and input/output token counts. KV Serving Lab computes the queueing, token completion times and page occupancy with its own simulation model.

## Verified replay

Both policies process 333 generated tokens and 4,178 token-work units. The continuous policy completes this window in 457 model ticks and uses more KV pages at peak.

| Policy | Elapsed ticks | Output tokens per tick | P95 time to first token (ticks) | P95 inter-token interval (ticks) | Peak pages |
| --- | ---: | ---: | ---: | ---: | ---: |
| Continuous | 457 | 0.7287 | 218 | 4 | 189 |
| Fixed cohort | 564 | 0.5904 | 325 | 4 | 133 |

From the repository root, run the checked-in input with Node.js. The JSON report includes the request-level timing and complete event trace for each policy.

```sh
node cli.js compare examples/azure/input.json
```

## Regenerate the input

The converter uses Python 3.8+ and its standard library. Download the exact CSV bytes, verify their SHA-256 and rebuild the JSON. Run from the repository root.

```sh
curl --fail --location --output AzureLLMInferenceTrace_code.csv https://raw.githubusercontent.com/Azure/AzurePublicDataset/77ed9f007086c68a9780a2091a1259523fef508d/data/AzureLLMInferenceTrace_code.csv
python examples/azure/convert.py AzureLLMInferenceTrace_code.csv --verify-source --count 8 --tick-ms 10 --out reproduced.json
python -c "from pathlib import Path; assert Path('reproduced.json').read_bytes() == Path('examples/azure/input.json').read_bytes()"
```

The official CSV SHA-256 is `54e9a6d2a4bd06ba1e060304b900abbc74cbea53de96506e60fe5bb4f2277fb6`. Optional controls `--count` (1–64) and `--tick-ms` (positive integer) change the window size and arrival mapping. Supply `--out` with a different file name for an alternative replay. Omit `--verify-source` to use another local CSV with the same three fields.

## Selection and timing

Scan rows in file order, moving the candidate window forward one row at a time. Choose the first complete window with nondecreasing timestamps, prompt and output lengths each within 1–2,048, a total of at most 16,384 token-work units (sum of prompt + output − 1), and a final quantized arrival of at most 1,000,000. Policy outcomes play no part in window selection.

With the default arguments, data rows **52–59**, counting from one after the header, are the earliest eligible window. The timestamps span 2023-11-16 18:17:40.7590070 through 18:17:42.6714890 as printed in the CSV. The converter gives each request a row-based ID, preserves its original token counts, and sets arrival to the elapsed time from the first row divided by 10 milliseconds, rounded down. Ties retain file order. Timestamp subtraction uses integer nanoseconds.

The experiment uses a 4,096-token pool, 16-token pages, 16 token lanes, a 64-token scheduling budget, 32-token chunks and an eight-request active limit. The arrival scale is a modeling choice. The service tick has no measured conversion to wall-clock time, so the latency and throughput numbers above are simulator outputs. The token constraints exclude longer prompts and the short eligible window supports a local comparison only.

## Data credit

Microsoft Azure Public Dataset, *Azure LLM inference trace 2023*, code workload. The derived `input.json` uses the data under CC BY 4.0. Transformations comprise the contiguous subset, new row IDs, relative quantized arrival times, JSON representation and added simulator configuration. [Pinned dataset description](https://github.com/Azure/AzurePublicDataset/blob/77ed9f007086c68a9780a2091a1259523fef508d/AzureLLMInferenceDataset2023.md) · [Pinned source CSV](https://github.com/Azure/AzurePublicDataset/blob/77ed9f007086c68a9780a2091a1259523fef508d/data/AzureLLMInferenceTrace_code.csv) · [Upstream license](https://github.com/Azure/AzurePublicDataset/blob/77ed9f007086c68a9780a2091a1259523fef508d/LICENSE) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

Pratyush Patel, Esha Choukse, Chaojie Zhang, Aashaka Shah, Íñigo Goiri, Saeed Maleki and Ricardo Bianchini. *Splitwise: Efficient Generative LLM Inference Using Phase Splitting*. ISCA 2024. [Paper](https://www.microsoft.com/en-us/research/publication/splitwise-efficient-generative-llm-inference-using-phase-splitting/)
