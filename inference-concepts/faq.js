/* Curated answers for the concepts deck's Ask box (Markdown; [[id]] links to a slide).
 * These answer offline, and they are also given to the live model as context. */
window.FAQ = [
  {
    q: "Is there a formula that ties queue depth, batch size and GPU width together? Where are they set, and is the point to optimize them?",
    keys: "queue depth batch size gpu width formula relationship correlation parameters optimize tune set component config standard equation",
    slides: ["little", "chain", "batching", "knee"],
    a: `**No single formula, but three relationships, and our data fits all three.**

1. **Little's Law** (the only true law): *in flight = throughput × latency*. It held at every point we measured. See [[little]].
2. **Batch size is limited by what's waiting.** A batch is at most \`max_batch_size\`, and in practice it's what arrived while the previous batch ran, plus anything arriving during the queue delay. With synchronous clients and one model copy, roughly half the requests in flight are on the GPU and half are waiting: 4 in flight → batches of ≈ 2, exactly what we measured. (A rule of thumb for our setup, not a law.)
3. **The GPU's cost per batch:** *time(b) ≈ fixed overhead + b × per-image cost*. L4 + TensorRT: b=1 1.85 ms, b=4 2.18 ms, b=8 4.0 ms → 541 / 1,832 / 1,994 img/s. Flat from 1 to 4, then growing: that bend is the **GPU width** for this model, ≈ 4–8 images. Past it, bigger batches add latency, not throughput: the [[knee]].

| Parameter | Where it's set |
|---|---|
| Concurrency (in flight) | The clients and traffic. Load balancers and autoscalers can cap it (e.g. KServe \`containerConcurrency\`). |
| Queue depth | A **result**, not a setting. Triton can cap it with \`max_queue_size\`. |
| Batch size | Triton model config: \`max_batch_size\`, \`dynamic_batching { preferred_batch_size, max_queue_delay_microseconds }\` |
| Model copies | Triton model config: \`instance_group { count }\` |
| Changing shapes | The backend: TensorRT profile (min/opt/max) and precision |
| GPU width | Hardware choice; sharing (time-slicing, MIG) via the GPU Operator |

**Is optimizing them the point?** Mostly yes, with one refinement: the goal is the **lowest cost per request that still meets a latency target** (e.g. p95 ≤ 10 ms), not the biggest batch or the most throughput. Tune the server-side settings to the traffic you actually get, then add GPUs or replicas for the rest. The standard tool is **Triton Model Analyzer**, which sweeps these settings with perf_analyzer and reports the best config for a latency budget.`,
  },
  {
    q: "What does '1000 class scores' mean? What does ResNet-50 output?",
    keys: "1000 class classes scores output logits softmax probabilities imagenet label prediction classify classifier",
    slides: ["resnet"],
    a: `ResNet-50 was trained on **ImageNet**, a dataset with **1000 categories** ("classes"): golden retriever, tabby cat, school bus, espresso … For every image it returns **1000 numbers, one per class**: how strongly the image matches each category.

The highest score is the prediction. Apply *softmax* to turn the scores into probabilities that add up to 1 (e.g. "golden retriever 0.91, Labrador 0.05, …"). Most apps keep only the top 1 or top 5.

For serving this means the output is tiny: 1000 floats ≈ 4 KB per image, versus ≈ 600 KB of input pixels (224 × 224 × 3 floats). The work is all in the GPU math in between. See [[resnet]].`,
  },
  {
    q: "Why didn't batching give 4× the throughput with 4 clients?",
    keys: "4x four times speedup gain only 1.7 expected why batching not faster",
    slides: ["sync", "chain", "batching"],
    a: `Because the batches were only **≈ 2 images**, not 4. Our 4 clients were *synchronous*: each waits for its answer before sending the next request, so there are never more than 4 in flight. While one batch runs on the GPU, the others are still on their way back to clients — so Triton usually finds about 2 waiting.

Batch 2 is still much cheaper per image than batch 1, which is where the **1.7× (L4) / 1.9× (RTX 4060)** came from. With more clients the [[concurrency]] sweep reached 2.5× on the L4. See [[sync]] and [[chain]].`,
  },
  {
    q: "How many Triton servers can run on one GPU? Is there a maximum?",
    keys: "max maximum limit number multiple triton servers per gpu share pods replicas",
    slides: ["howmany", "timeslice"],
    a: `**Triton has no limit** — each server is just a process (a pod). Kubernetes gives a pod a whole GPU by default; **time-slicing** in the GPU Operator advertises one GPU as N so N pods can share it.

The real limits: **GPU memory** (each ResNet-50 server used ~450–530 MiB, mostly CUDA context) and **contention** — the GPU takes turns, it doesn't get wider. In Act 1, 4 servers used 3.9× the memory for only 1.1–1.3× the throughput.

Usually better: **one** Triton per GPU, with several models or model copies (\`instance_group\`) and dynamic batching. For hard isolation, use MIG (A100/H100-class) or separate GPUs. See [[howmany]].`,
  },
  {
    q: "What is the relationship between Triton and TensorRT?",
    keys: "triton tensorrt relationship difference same vs versus backend engine compiler server",
    slides: ["tritontrt", "triton", "tensorrt"],
    a: `**Triton is the server; TensorRT is one of the engines it can run.** You can use either without the other.

- **Triton** takes requests over HTTP/gRPC, queues and batches them, and hands them to a *backend*.
- **TensorRT** compiles a model into an *engine* optimised for one GPU, and runs it fast.

Triton can run TensorRT engines directly (TensorRT backend), or a backend like ONNX Runtime can call TensorRT internally — that's what we did in Act 2: *Triton → ONNX Runtime → TensorRT*. Act 1 was *Triton → ONNX Runtime → cuDNN*. Analogy: Triton is the restaurant, TensorRT a very fast oven. See [[tritontrt]].`,
  },
  {
    q: "What does GPU width mean?",
    keys: "gpu width wide sms streaming multiprocessors parallel capacity cores fill",
    slides: ["gpu", "knee"],
    a: `How much work the GPU can do **at the same time**. A GPU is many small cores grouped into SMs (streaming multiprocessors): the L4 has 58, the RTX 4060 Laptop 24. One small request (one ResNet-50 image) can't keep them all busy, so batching packs several requests into one run to fill the width.

You can measure it: on the L4 with TensorRT, batch 1 takes 1.85 ms and batch 4 only 2.18 ms — four images for almost the price of one. The point where time starts growing with batch size (≈ 4–8 here) is the effective width for this model. See [[gpu]].`,
  },
  {
    q: "Time-slicing vs MPS vs MIG: what's the difference?",
    keys: "time-slicing timeslicing mps mig multi-instance multi-process sharing partition isolation",
    slides: ["timeslice", "howmany"],
    a: `Three ways to share one GPU:

| | How | Isolation | Our GPUs |
|---|---|---|---|
| **Time-slicing** | Processes take turns | None (shared memory, faults) | ✅ used in Act 1 |
| **MPS** | Kernels from several processes run at once | Limited | possible |
| **MIG** | GPU split into up to 7 hardware slices | Strong (memory + compute) | ❌ needs A100/H100-class |

All three are configured through the GPU Operator. None of them adds compute — they divide it. See [[timeslice]].`,
  },
  {
    q: "Why can DCGM GPU utilization be misleading?",
    keys: "dcgm util utilization misleading 100% wrong busy metric efficiency",
    slides: ["dcgm", "utilization"],
    a: `\`DCGM_FI_DEV_GPU_UTIL\` is the **fraction of time any kernel was running**, not how much of the GPU was used. One tiny kernel running all the time reads 100%.

In Act 1 on the L4, util **fell** from 71% to 55% while throughput **rose** from 388 to 500 img/s. Judge GPUs by throughput at a latency target, plus memory; use profiling metrics (SM active, occupancy) when you need "how full". See [[dcgm]] and [[utilization]].`,
  },
  {
    q: "What is Little's Law?",
    keys: "little's law littles queue equation in flight throughput latency",
    slides: ["little"],
    a: `**In flight = throughput × latency** (average or, in our tables, median). It's a law of queues, so it holds for any stable system.

L4, 16 requests in flight: 1,263 img/s × 12.7 ms ≈ 16. Fix two of the three and the third is decided — e.g. to get more throughput at the same concurrency, you *must* cut latency. See [[little]].`,
  },
  {
    q: "Why p95 instead of average latency?",
    keys: "p95 p99 percentile tail average mean median slo latency",
    slides: ["p95"],
    a: `Users notice the slow requests, and averages hide them. **p95** = 95% of requests are faster than this.

Our clearest example: Act 2 on the CUDA provider had a fine median (5.7 ms) but **p95 of 123 ms** on the L4 — the cuDNN re-tuning stalls only showed in the tail. Service-level objectives are written on p95/p99 for this reason. See [[p95]].`,
  },
  {
    q: "How do I find the best configuration for my model and GPU?",
    keys: "best config configuration find tune optimize model analyzer sweep search automatic",
    slides: ["knee", "concurrency"],
    a: `Measure it, don't guess. Sweep concurrency (as \`make sweep\` does) and find the [[knee]]; then try batch sizes, queue delays, model copies and precision, and pick the cheapest setting that meets your p95 target.

**Triton Model Analyzer** automates exactly this: it runs perf_analyzer across many model configs and reports the best ones for a throughput or latency goal. Re-run it whenever the model, GPU, precision or traffic pattern changes.`,
  },
  {
    q: "Where are these settings in the demo repo?",
    keys: "where repo file config.pbtxt model-config yaml lib.sh settings configured ai-demo-triton",
    slides: ["batching", "tritontrt"],
    a: `In **ai-demo-triton**:

- \`manifests/model-config.yaml\` — the model's \`config.pbtxt\`: \`max_batch_size\`, the TensorRT accelerator and its shape profile (1 / 4 / 8).
- \`scripts/lib.sh\` → \`model_config\` / \`set_batching\` — builds the batching variants and reloads them **live** through Triton's API.
- \`config.env\` — \`MAX_BATCH_SIZE\`, \`GOOD_DELAY_US\`, \`GOOD_PREFERRED\`, \`ACCEL\`, sweep range.

Time-slicing lives in **ai-demo-gpu-operator** (the device plugin's sharing config).`,
  },
  {
    q: "How does this change for LLMs?",
    keys: "llm large language model tokens vllm continuous batching kv cache different",
    slides: ["shapes", "batching", "recap"],
    a: `The same ideas apply, with two big twists:

- **Every token is a step.** A request isn't one GPU run but hundreds. LLM servers (vLLM, TensorRT-LLM, NIM) use **continuous batching**: requests join and leave the batch between token steps.
- **Memory, not compute, is usually the limit.** Each request keeps a KV cache that grows with its length; vLLM's PagedAttention manages it like virtual memory.

You'll still see Little's Law, a knee, and the throughput-vs-p95 trade-off — measured in tokens/s and time-to-first-token. That's the vLLM demo.`,
  },
];
