type AnyFunction = (...args: never[]) => unknown

export type DeepPartial<T> = T extends AnyFunction
  ? T
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T
