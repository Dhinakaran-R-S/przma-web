// AI mode: client-side TFLite inference and data curation, per your
// direction that this run on-device rather than round-tripping to a
// server — consistent with PRZMA's existing on-device/offline-capable
// design principle for its multimodal pipeline. Uses LiteRT.js
// (core/ai/tflite.web.ts) on web; the React Native equivalent
// (core/ai/tflite.native.ts) exists but isn't wired into anything yet
// since there's no RN app in this pass.
//
// What this demonstrates end to end: load a .tflite model client-side
// → run inference on local input → apply a curation decision (keep/
// discard, or a label) → log the result to the canvas's shared
// activity stream via recordActivity (mode: AI) → the same
// ActivityFeed and CalendarMode-style per-object history work for it
// automatically, with zero backend changes, because AI activity is
// just another `mode` value on Przma.Canvas.Activity.
//
// This is a working SHAPE, not a finished feature — there's no real
// model wired in (see MODEL_URL below) and the "input" is a
// placeholder synthetic vector standing in for whatever real signal
// (an image, an audio clip, a sensor reading) your actual model
// expects. Replace both before this does anything meaningful.
import { useEffect, useRef, useState } from 'react';
import { createWebTFLiteRunner } from '../../core/ai/tflite.web';
import { curate, type AIInferenceRunner, type AIModelHandle, type CurationResult } from '../../core/ai/AIInferenceRunner';
import { useRecordActivity } from '../../core/hooks/useCanvasActivity';

// Replace with a real hosted .tflite model and the LiteRT.js WASM
// asset directory — see the caveats in core/ai/tflite.web.ts about
// verifying loadLiteRt's expected path shape.
const MODEL_URL = '/models/placeholder.tflite';
const WASM_DIR = '/litert-wasm/';

export default function AIMode({ circleId }: { circleId: string }) {
  const runnerRef = useRef<AIInferenceRunner | null>(null);
  const modelRef = useRef<AIModelHandle | null>(null);
  const recordActivity = useRecordActivity();

  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CurationResult | null>(null);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setStatus('loading');

    runnerRef.current = createWebTFLiteRunner(WASM_DIR);
    runnerRef.current
      .loadModel(MODEL_URL)
      .then((handle) => {
        if (cancelled) return;
        modelRef.current = handle;
        setStatus('ready');
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to load model.');
        setStatus('error');
      });

    return () => {
      cancelled = true;
      if (runnerRef.current && modelRef.current && runnerRef.current.dispose) {
        runnerRef.current.dispose(modelRef.current);
      }
    };
  }, []);

  async function runCuration() {
    if (!runnerRef.current || !modelRef.current) return;
    setRunning(true);
    setError(null);

    try {
      // Placeholder input — swap for real preprocessed signal (e.g. an
      // image tensor, an audio embedding) shaped to match your actual
      // model's expected input.
      const syntheticInput = new Float32Array(16).map(() => Math.random());

      const curationResult = await curate(runnerRef.current, modelRef.current, syntheticInput, (output) => {
        const confidence = output[0]?.[0] ?? 0;
        const decision = confidence > 0.5 ? 'keep' : 'discard';
        return {
          decision,
          confidence,
          summary: `${decision === 'keep' ? 'Kept' : 'Discarded'}: confidence ${confidence.toFixed(2)}`,
        };
      });

      setResult(curationResult);

      await recordActivity({
        mode: 'AI',
        verb: curationResult.decision,
        objectType: 'CurationResult',
        objectId: crypto.randomUUID(),
        circleId,
        summary: curationResult.summary,
        payload: JSON.stringify(curationResult),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Inference failed.');
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="ai-mode">
      <h3>AI mode — on-device inference &amp; curation</h3>

      {status === 'loading' && <p>Loading model…</p>}
      {status === 'error' && <p className="form-error">{error}</p>}

      {status === 'ready' && (
        <button onClick={runCuration} disabled={running}>
          {running ? 'Running…' : 'Run curation on sample input'}
        </button>
      )}

      {result && (
        <div className="curation-result">
          <strong>{result.decision}</strong> (confidence {result.confidence.toFixed(2)})
          <p>{result.summary}</p>
        </div>
      )}
    </div>
  );
}
