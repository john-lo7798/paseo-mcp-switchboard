// React Native's ambient types omit these statics. Both are available in the daemon's Node runtime.
export const nodeAbortSignal = AbortSignal as typeof AbortSignal & {
  any(signals: AbortSignal[]): AbortSignal;
  timeout(milliseconds: number): AbortSignal;
};
