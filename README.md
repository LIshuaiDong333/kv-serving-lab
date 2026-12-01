# KV Serving Lab

A reproducible, discrete-event workbench for LLM serving. Replay the same arrivals under fixed-cohort and iteration-level admission, trace KV page ownership and sweep latency–throughput tradeoffs. The browser and Node CLI execute the same deterministic engine.

[Open the interactive lab](https://lishuaidong333.github.io/kv-serving-lab/) · [Project index](https://github.com/LIshuaiDong333)

![Chat burst experiment showing both admission policies, a KV residency plot and an inspected mixed prefill/decode iteration.](preview.png)

## Run an experiment

### Request interference · project-original extension

[Open the leave-one-out replay](https://lishuaidong333.github.io/kv-serving-lab/#request-interference). Select an arrival to omit. Both simulations use the same policy, device settings, and surviving requests. Each peer's change in first-token latency is split into time queued and time from admission to the first emitted token. Finish time is measured separately. Workload volume changes when a request is removed, so this measures its marginal effect on these peers under the modeled scheduler.

Try **Memory pressure**, **Continuous**, omit **A**. D gets its first token at 9 ticks after arrival instead of 26: it saves 20 ticks in the queue and spends 3 more after admission. B gets its first token 2 ticks later. Removing work can alter the composition and duration of subsequent batches. Inspect the per-peer results from the CLI:

```sh
node cli.js interference pressure A continuous
```

Open `index.html` in a browser or run the CLI with Node.js 18+. The simulator has zero package dependencies. The **Memory pressure** preset shows requests waiting for KV credits while physical pages are still free. Use the slider to inspect the waiting request and switch policies to trace its admission.

```sh
node cli.js compare pressure > report.json
node cli.js compare examples/minimal.json
node cli.js sweep pressure --budgets 4,8,12 --pages 4,8,16 > sweep.json
node --test
```

The `burst`, `pressure` and `staggered` presets are synthetic. The [Azure workload demo](https://lishuaidong333.github.io/kv-serving-lab/?example=azure) opens an eight-request sample derived from public production request metadata. Its [mapping and provenance](examples/azure/) are included. On the hosted lab, select **Azure · public trace** to replay the bundled JSON. Run `node cli.js compare examples/azure/input.json` to replay it. The browser's **Edit or import a trace** panel can also read the same input file locally.

### A hand-checkable result

[The two-request fixture](examples/minimal.json) has a two-token iteration budget, two-token pages and room for four pages. Request A arrives at tick 0 with three prompt tokens and two output tokens. B arrives at tick 1 with one token in each phase's length field (one prompt, one output).

| Policy | A output ticks | B output ticks | P95 TTFT | Output tokens / tick |
| --- | --- | --- | ---: | ---: |
| Continuous | 2, 3 | 2 | 2 | 1.00 |
| Fixed cohort | 2, 3 | 4 | 3 | 0.75 |

Both policies execute five forward token positions. Continuous admission fills spare capacity with B in the second iteration. Fixed admission holds B until A finishes.

## Model

1. **Admission.** Requests enter FIFO order by arrival. Equal arrivals retain their input order. Continuous admission can add arrivals at each iteration boundary. A fixed cohort admits a group when the prior group is empty. Both release each completed request and emit its output immediately. If the FIFO head cannot enter, later requests wait behind it.
2. **KV pages.** The device has `floor(capacityTokens / pageSize)` physical pages. Admission commits credits for `ceil((prompt + output - 1) / pageSize)` pages per request. A block table acquires physical page IDs on demand as cached token positions grow. Completion returns these IDs to the free list. Holding credits until completion ensures every admitted request can finish. It assumes known output lengths and makes conservative head-of-line blocking visible.
3. **Token work.** Each iteration serves one token per ready decoder first. Remaining budget serves at most one chunk per waiting prompt. Service order rotates within each phase. The final prefill chunk produces the first output token, then each later decode step caches the previous output token and emits the next.
4. **Time.** Processing `k` token positions takes `ceil(k / tokenLanes)` virtual ticks. All tokens produced by the iteration are observed at its end. Arrivals during an iteration become eligible at the next boundary. An empty system jumps to the next arrival.
5. **Scope.** One device, a single FIFO admission queue, known lengths, integer arrival times and no prefix sharing, recomputation, preemption or swapping. Prefill and decode positions have equal cost in this model. Hardware-specific FLOPs, attention context length, bandwidth, parallel communication and kernel timings require separate measurement. Reported ticks describe the simulation.

### Input contract

An experiment object contains a `requests` array and an optional `config` object. Each request has a unique `id`, a nonnegative integer `arrival`, a positive integer prompt length `prompt` and a positive output length `output`. The browser's text editor accepts the array. The CLI and file importer accept the entire object. Up to 64 requests and 16,384 forward token positions are supported per experiment.

| Configuration | Default | Unit |
| --- | ---: | --- |
| `tokenBudget` | 12 | maximum forward token positions per iteration |
| `tokenLanes` | 4 | positions processed per virtual tick |
| `chunkSize` | 8 | maximum prefill positions per request per iteration |
| `maxActive` | 6 | simultaneous admitted requests |
| `capacityTokens` | 128 | total KV token slots before page rounding |
| `pageSize` | 8 | token positions per page |

### Read the report

- **TTFT** is the delay from arrival to first output. **ITL** pools the gaps between consecutive emissions across all requests. P95 uses nearest rank. When every request emits one token, P95 ITL is `null`.
- **Throughput** divides total emitted output tokens by the time from the first arrival to final completion, including intervening idle spans. **Total work** counts both prefill and decode positions.
- Work events preserve token operations, newly allocated page IDs, waiting reason, live and committed page counts before release, released IDs, and free pages after release. **Peak padding** measures unused tail slots within live pages. `memoryWaitTicks` counts iteration time when the FIFO head was blocked specifically by insufficient credits. Time behind a closed cohort or a full active slot limit is classified separately.
- The **parameter sweep** crosses every budget, page size and policy using one workload and a fixed slot capacity. Page rounding can make a cell infeasible. A feasible cell is dominated if another feasible cell has at least its throughput and at most its P95 TTFT, with at least one strict improvement. All undominated cells are labeled **Frontier**, including exact ties. The search is limited to the supplied grid.
- **Export report** saves both traces and the most recent sweep. `cli.js compare` emits the two traces. `cli.js sweep` emits just the grid, configuration and workload.

## Technical references

The physical block model draws on paged KV management. The policy comparison isolates admission at iteration boundaries. Chunked prefill shares an iteration with decode. This workbench implements the simplified rules above as an independent teaching and research tool. [PagedAttention, SOSP 2023](https://arxiv.org/abs/2309.06180) · [Orca, OSDI 2022](https://www.usenix.org/conference/osdi22/presentation/yu) · [Sarathi-Serve, OSDI 2024](https://arxiv.org/abs/2403.02310)
