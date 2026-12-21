/**
 * Runtime compatibility polyfills for older Android System WebView (Android 10-12 / Chrome 89-116)
 * and iOS 16.6 Safari (which lacks ES2024 Object.groupBy / Map.groupBy used by foliate-js).
 * Imported as the very first module in `src/main.tsx`.
 */

export function groupByObject<T, K extends PropertyKey>(
  items: Iterable<T>,
  callbackFn: (item: T, index: number) => K,
): Record<K, T[]> {
  const result = Object.create(null) as Record<K, T[]>;
  let index = 0;
  for (const item of items) {
    const key = callbackFn(item, index);
    index += 1;
    if (result[key]) {
      result[key].push(item);
    } else {
      result[key] = [item];
    }
  }
  return result;
}

export function groupByMap<T, K>(
  items: Iterable<T>,
  callbackFn: (item: T, index: number) => K,
): Map<K, T[]> {
  const result = new Map<K, T[]>();
  let index = 0;
  for (const item of items) {
    const key = callbackFn(item, index);
    index += 1;
    const bucket = result.get(key);
    if (bucket) {
      bucket.push(item);
    } else {
      result.set(key, [item]);
    }
  }
  return result;
}

export function installWebViewPolyfills(target: typeof globalThis = globalThis): void {
  const Obj = target.Object as unknown as Record<string, unknown>;
  if (typeof Obj.groupBy !== 'function') {
    Object.defineProperty(target.Object, 'groupBy', {
      value: groupByObject,
      writable: true,
      configurable: true,
    });
  }

  if (typeof Obj.hasOwn !== 'function') {
    Object.defineProperty(target.Object, 'hasOwn', {
      value: (obj: object, prop: PropertyKey) =>
        Object.prototype.hasOwnProperty.call(obj, prop),
      writable: true,
      configurable: true,
    });
  }

  const MapCtor = target.Map as unknown as Record<string, unknown>;
  if (typeof MapCtor.groupBy !== 'function') {
    Object.defineProperty(target.Map, 'groupBy', {
      value: groupByMap,
      writable: true,
      configurable: true,
    });
  }

  const ArrProto = target.Array.prototype as unknown as Record<string, unknown>;
  if (typeof ArrProto.at !== 'function') {
    Object.defineProperty(target.Array.prototype, 'at', {
      value: function at<T>(this: T[], index: number): T | undefined {
        const len = this.length;
        const n = Math.trunc(index) || 0;
        const k = n >= 0 ? n : len + n;
        if (k < 0 || k >= len) return undefined;
        return this[k];
      },
      writable: true,
      configurable: true,
    });
  }

  if (typeof ArrProto.findLast !== 'function') {
    Object.defineProperty(target.Array.prototype, 'findLast', {
      value: function findLast<T>(
        this: T[],
        predicate: (value: T, index: number, array: T[]) => unknown,
        thisArg?: unknown,
      ): T | undefined {
        for (let i = this.length - 1; i >= 0; i -= 1) {
          if (predicate.call(thisArg, this[i], i, this)) return this[i];
        }
        return undefined;
      },
      writable: true,
      configurable: true,
    });
  }

  if (typeof ArrProto.findLastIndex !== 'function') {
    Object.defineProperty(target.Array.prototype, 'findLastIndex', {
      value: function findLastIndex<T>(
        this: T[],
        predicate: (value: T, index: number, array: T[]) => unknown,
        thisArg?: unknown,
      ): number {
        for (let i = this.length - 1; i >= 0; i -= 1) {
          if (predicate.call(thisArg, this[i], i, this)) return i;
        }
        return -1;
      },
      writable: true,
      configurable: true,
    });
  }

  if (typeof ArrProto.toSorted !== 'function') {
    Object.defineProperty(target.Array.prototype, 'toSorted', {
      value: function toSorted<T>(this: T[], compareFn?: (a: T, b: T) => number): T[] {
        return [...this].sort(compareFn);
      },
      writable: true,
      configurable: true,
    });
  }

  if (typeof ArrProto.toReversed !== 'function') {
    Object.defineProperty(target.Array.prototype, 'toReversed', {
      value: function toReversed<T>(this: T[]): T[] {
        return [...this].reverse();
      },
      writable: true,
      configurable: true,
    });
  }

  const StrProto = target.String.prototype as unknown as Record<string, unknown>;
  if (typeof StrProto.at !== 'function') {
    Object.defineProperty(target.String.prototype, 'at', {
      value: function at(this: string, index: number): string | undefined {
        const len = this.length;
        const n = Math.trunc(index) || 0;
        const k = n >= 0 ? n : len + n;
        if (k < 0 || k >= len) return undefined;
        return this.charAt(k);
      },
      writable: true,
      configurable: true,
    });
  }

  const PromiseCtor = target.Promise as unknown as Record<string, unknown>;
  if (typeof PromiseCtor.withResolvers !== 'function') {
    Object.defineProperty(target.Promise, 'withResolvers', {
      value: function withResolvers<T>() {
        let resolve!: (value: T | PromiseLike<T>) => void;
        let reject!: (reason?: unknown) => void;
        const promise = new Promise<T>((res, rej) => {
          resolve = res;
          reject = rej;
        });
        return { promise, resolve, reject };
      },
      writable: true,
      configurable: true,
    });
  }
}

installWebViewPolyfills();
