// Web implementation of AIInferenceRunner, using LiteRT.js — Google's
// JavaScript binding that runs .tflite models directly in the browser
// via WebGPU (announced/released 2026 as the successor to the older,
// more limited @tensorflow/tfjs-tflite WASM path). This is a genuinely
// current API, not carried over from older TFLite-on-web tooling —
// confirmed via a live search rather than assumed from training data,
// since this space has moved fast:
// https://developers.googleblog.com/litertjs-googles-high-performance-web-ai-inference/
//
// I have NOT run this code against a real @litertjs/core install, and
// one specific detail from that page's example is unclear to me:
// the `accelerator: webgpu` option's `webgpu` value — the import path
// for that value (a separate `@litertjs/webgpu` package? a string
// literal `"webgpu"`? an export of `@litertjs/core` itself?) wasn't
// shown clearly in what I could extract from the page. Confirm the
// exact import for the accelerator option, the WASM asset path
// `loadLiteRt` expects, and the current package name/version against
// https://github.com/google-ai-edge/LiteRT (or whatever the current
// canonical repo is) before shipping this.
import type { AIInferenceRunner, AIModelHandle } from './AIInferenceRunner';

// @ts-expect-error — verify this import against the installed
// @litertjs/core version; API surface may differ from what's shown
// on the announcement blog post.
import { loadLiteRt, loadAndCompile, Tensor } from '@litertjs/core';

let runtimeReady: Promise<void> | null = null;

function ensureRuntime(wasmDir: string): Promise<void> {
  if (!runtimeReady) {
    runtimeReady = loadLiteRt(wasmDir);
  }
  return runtimeReady;
}

export function createWebTFLiteRunner(wasmDir: string): AIInferenceRunner {
  return {
    async loadModel(modelRef: string): Promise<AIModelHandle> {
      await ensureRuntime(wasmDir);
      // `accelerator` option per the LiteRT.js announcement — verify
      // the exact value/import per the caveat above. Falling back to
      // CPU (omit the option) is the safe default if WebGPU isn't
      // available in the target browser; add a capability check
      // (`navigator.gpu`) before relying on WebGPU in production.
      const compiled = await loadAndCompile(modelRef, {});
      return { _platformHandle: compiled };
    },

    async run(model: AIModelHandle, input: Float32Array): Promise<Float32Array[]> {
      const compiled = model._platformHandle as {
        run: (t: unknown) => Promise<Array<{ moveTo: (target: string) => Promise<{ toTypedArray: () => Float32Array }> }>>;
      };

      // Shape here ([1, input.length]) is a placeholder — the real
      // shape must match what the specific .tflite model expects
      // (e.g. [1, 3, 224, 224] for an image model). Pass shape in
      // from the caller once you have a concrete model; not
      // generalized here since it's model-specific, not
      // runner-specific.
      const inputTensor = new Tensor(input, [1, input.length]);
      const results = await compiled.run(inputTensor);

      const outputs: Float32Array[] = [];
      for (const result of results) {
        const cpuTensor = await result.moveTo('wasm');
        outputs.push(cpuTensor.toTypedArray());
      }
      return outputs;
    },
  };
}
