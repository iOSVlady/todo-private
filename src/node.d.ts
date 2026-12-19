// The few Node built-ins the worker uses; it runs in Node, but the plugin has no @types/node.
declare module 'node:fs/promises' {
  export function readFile(path: string | URL, encoding: 'utf8' | 'base64'): Promise<string>
  export function writeFile(path: string, data: string, encoding?: 'base64'): Promise<void>
  export function mkdir(path: string, options: { recursive: true }): Promise<string | undefined>
  export function mkdtemp(prefix: string): Promise<string>
  export function readdir(path: string): Promise<string[]>
  export type Dirent = { name: string; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }
  export function readdir(path: string, options: { withFileTypes: true }): Promise<Dirent[]>
  export function symlink(target: string, path: string): Promise<void>
  export function rename(from: string, to: string): Promise<void>
  export function rm(path: string, options?: { force?: boolean; recursive?: boolean }): Promise<void>
  export function stat(path: string): Promise<{ isDirectory(): boolean; isFile(): boolean; size: number; mtimeMs: number }>
}

declare module 'node:os' {
  export function tmpdir(): string
  export function homedir(): string
}

declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: string[],
    options: { timeout: number; signal: AbortSignal; maxBuffer: number },
    done: (error: Error | null, stdout: string, stderr: string) => void
  ): void
}

declare module 'node:fs' {
  export function existsSync(path: string): boolean
}

declare module 'node:path' {
  export function dirname(path: string): string
  export function join(...parts: string[]): string
}

declare const process: { platform: string; execPath: string }
