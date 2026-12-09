// Shared, platform-agnostic contract for the AI mode's client-side
// inference and data curation. The actual model runtime is NOT
// shareable between web and React Native — web runs .tflite models via
// WebGPU/WASM (LiteRT.js) and React Native runs them via a native
// module (react-native-fast-tflite) — but this interface, and the
// curation/activity-logging logic built on top of it, are shared.
//
// See tflite.web.ts and tflite.native.ts for the two implementations.
export interface AIInferenceRunner {
  /** Load and prepare a .tflite model for inference. `modelRef` is a
   *  platform-appropriate reference (a URL on web, a bundled asset
   *  path via `require(...)` on React Native — see each
   *  implementation). */
  loadModel(modelRef: string): Promise<AIModelHandle>;

  /** Run inference on already-prepared input data (already resized /
   *  normalized to whatever shape the model expects — that
   *  preprocessing is model-specific and out of scope for this
   *  interface). Returns the raw output buffer(s); interpreting them
   *  (e.g. argmax over class scores) is the caller's job. */
  run(model: AIModelHandle, input: Float32Array): Promise<Float32Array[]>;

  /** Release any native/GPU resources held by the model, if the
   *  runtime requires it. Optional — not every runtime needs explicit
   *  disposal. */
  dispose?(model: AIModelHandle): void;
}

export interface AIModelHandle {
  /** Opaque handle — treat as a black box, only pass it back into
   *  `run`/`dispose` on the SAME runner instance that produced it. */
  readonly _platformHandle: unknown;
}

export interface CurationResult {
  /** Whatever the caller wants curated — e.g. "keep" / "discard" for a
   *  captured data point, or a label/category. Left generic since
   *  "data curation" covers more than one shape of decision. */
  decision: string;
  confidence: number;
  /** Short human-readable line, suitable as a CanvasActivity summary,
   *  e.g. "Kept: high-confidence LiGHT Moment (0.94)". */
  summary: string;
}

/**
 * Shared curation pipeline: run inference, then apply a
 * caller-supplied decision function to the model's output. This is
 * the part of "AI mode inferencing and data curation" that's genuinely
 * platform-agnostic — everything upstream (getting a runner, loading a
 * model) and downstream (logging the result to the canvas activity
 * stream via useRecordActivity) is the same on web and React Native,
 * only the AIInferenceRunner implementation differs.
 */
export async function curate(
  runner: AIInferenceRunner,
  model: AIModelHandle,
  input: Float32Array,
  decide: (output: Float32Array[]) => CurationResult
): Promise<CurationResult> {
  const output = await runner.run(model, input);
  return decide(output);
}
