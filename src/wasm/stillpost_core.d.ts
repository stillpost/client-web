/* tslint:disable */
/* eslint-disable */

/**
 * Streaming SHA-384 over a whole file (§14.4 digest).
 */
export class FileHasher {
    free(): void;
    [Symbol.dispose](): void;
    finish(): string;
    constructor();
    update(data: Uint8Array | number[]): void;
}

export function call(method: string, args_json: string): string;

/**
 * Bulk-data entry point (attachments); see `client::call_bin`.
 */
export function call_bin(method: string, args_json: string, data: Uint8Array | number[]): Uint8Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_filehasher_free: (a: number, b: number) => void;
    readonly call: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly call_bin: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly filehasher_finish: (a: number) => [number, number];
    readonly filehasher_new: () => number;
    readonly filehasher_update: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
