// React Native implementation of AIInferenceRunner, using
// react-native-fast-tflite (a real, actively maintained package,
// confirmed via a live search rather than assumed —
// https://github.com/mrousavy/react-native-fast-tflite). NOT wired
// into an actual React Native app in this pass — there isn't one yet
// — this file exists to prove the AIInferenceRunner interface is
// genuinely implementable on both platforms, and to be the starting
// point when the RN canvas app is built.
//
// Install (per the package's README):
//   yarn add react-native-fast-tflite react-native-nitro-modules
//
// The package loads models via `require('assets/my-model.tflite')` —
// a Metro bundler asset reference, not a URL — which is a real
// difference from the web runner's URL-based `loadModel(modelRef)`
// and is why `modelRef` here is typed loosely (it needs to be
// whatever `require(...)` produces, which TypeScript sees as
// `number` under React Native's asset typing — verify against your
// RN + TypeScript + Metro config).
import type { AIInferenceRunner, AIModelHandle } from './AIInferenceRunner';

// @ts-expect-error — verify this import against the installed
// react-native-fast-tflite version.
import { loadTensorflowModel } from 'react-native-fast-tflite';

export function createNativeTFLiteRunner(): AIInferenceRunner {
  return {
    async loadModel(modelRef: string): Promise<AIModelHandle> {
      // `modelRef` should be a Metro `require(...)` result in real
      // usage (e.g. `require('assets/light-moment-classifier.tflite')`),
      // not a string path — this signature will need adjusting once
      // this is wired into a real RN app. GPU delegate options
      // (`['android-gpu']`, `['core-ml']`, `['nnapi']`) go as the
      // loader's second argument per the package's README; omitted
      // here (falls back to CPU) until you've picked one per-platform.
      const model = await loadTensorflowModel(modelRef as unknown as number, []);
      return { _platformHandle: model };
    },

    async run(model: AIModelHandle, input: Float32Array): Promise<Float32Array[]> {
      const tfliteModel = model._platformHandle as {
        run: (inputs: ArrayBuffer[]) => Promise<ArrayBuffer[]>;
      };

      // react-native-fast-tflite works in ArrayBuffers, not
      // Float32Array directly — confirm this conversion round-trips
      // correctly for your model's expected dtype (float32 assumed
      // here; a quantized int8 model would need a different buffer
      // view).
      const outputBuffers = await tfliteModel.run([input.buffer]);
      return outputBuffers.map((buf) => new Float32Array(buf));
    },
  };
}
