export interface VsCodeApi<TOut = unknown, TState = unknown> {
  postMessage(message: TOut): void;
  getState(): TState | undefined;
  setState(state: TState): void;
}

declare global {
  function acquireVsCodeApi<TOut = unknown, TState = unknown>(): VsCodeApi<
    TOut,
    TState
  >;
}

let cached: VsCodeApi | undefined;

function toPlain<T>(value: T): T {
  if (value === undefined || value === null || typeof value !== "object") {
    return value;
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

export function getVsCodeApi<TOut = unknown, TState = unknown>(): VsCodeApi<
  TOut,
  TState
> {
  if (!cached) {
    if (typeof acquireVsCodeApi === "function") {
      const raw = acquireVsCodeApi();
      cached = {
        postMessage(message) {
          raw.postMessage(toPlain(message));
        },
        getState: () => raw.getState(),
        setState(next) {
          raw.setState(toPlain(next));
        },
      };
    } else {
      let state: unknown;
      cached = {
        postMessage() {},
        getState: () => state,
        setState(next) {
          state = next;
        },
      };
    }
  }
  return cached as VsCodeApi<TOut, TState>;
}
