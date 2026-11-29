/**
 * Turn whatever a geometry call throws into a code and a sentence a person
 * can act on. OpenCASCADE failures arrive as WebAssembly.Exception objects;
 * the kernel can name the C++ exception behind one.
 */
import type { KernelErrorCode } from '@/features/cad/engine/protocol';

export interface KernelError {
  code: KernelErrorCode;
  message: string;
}

export interface ExceptionReader {
  getExceptionMessage?: (e: never) => [string, string];
}

function isWasmException(e: unknown): boolean {
  const ctor = (globalThis as { WebAssembly?: { Exception?: abstract new (...args: never[]) => unknown } }).WebAssembly?.Exception;
  return typeof ctor === 'function' && e instanceof ctor;
}

/** A failure KashForge itself detected, with a message already written for people. */
export class OperationError extends Error {}

export function describeKernelError(e: unknown, reader?: ExceptionReader): KernelError {
  if (e instanceof OperationError) return { code: 'OPERATION_FAILED', message: e.message };
  if (isWasmException(e)) {
    let detail = '';
    try {
      const [type, message] = reader?.getExceptionMessage?.(e as never) ?? ['', ''];
      detail = [type, message].filter(Boolean).join(': ');
    } catch {
      // The kernel could not describe its own exception; the generic sentence below still stands.
    }
    return {
      code: 'KERNEL_EXCEPTION',
      message: `OpenCASCADE could not build this shape${detail ? ` (${detail})` : ''}. Check that the sizes make sense together.`,
    };
  }
  if (e instanceof Error) return { code: 'UNKNOWN', message: e.message || 'The geometry kernel failed without saying why.' };
  return { code: 'UNKNOWN', message: `The geometry kernel failed: ${String(e)}` };
}
