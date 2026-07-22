// Minimal typing for the VS Code webview bridge exposed inside webviews.
export interface VsCodeApi<TMessage> {
  postMessage(message: TMessage): void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
}

declare function acquireVsCodeApi<TMessage>(): VsCodeApi<TMessage>;

let cached: unknown;

/** Returns the singleton webview API (it may only be acquired once). */
export function getVsCodeApi<TMessage>(): VsCodeApi<TMessage> {
  if (!cached) {
    cached = acquireVsCodeApi<TMessage>();
  }
  return cached as VsCodeApi<TMessage>;
}
