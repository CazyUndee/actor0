/**
 * The slice of Neutralino's global API this app uses.
 *
 * Declared once, here, rather than in each module that touches it: two
 * `declare global` blocks for the same property are a type error, and the
 * duplication is how they drift. Only the methods this app actually calls are
 * described — a hand-written declaration that claims more than the framework
 * ships is worse than none, because the compiler would then bless a call that
 * fails at runtime.
 */

export type NeutralinoSpawnedProcess = { id: number; pid: number };

export type NeutralinoEvent = { detail: { id: string; action: string; data?: string } };

export type NeutralinoApi = {
  init?(): void;
  os?: {
    spawnProcess(command: string, options?: { cwd?: string; envs?: Record<string, string> }): Promise<NeutralinoSpawnedProcess>;
    /** Open a URL in the user's default browser — the desktop equivalent of `xdg-open`. */
    open(url: string): Promise<void>;
    showNotification?(title: string, content: string, icon?: string): Promise<void>;
    /** Native folder picker — the "browse…" affordance of a new conversation. */
    showFolderDialog?(title: string): Promise<string>;
    /** Known platform folder ("data", "temp", ...). */
    getPath?(name: string): Promise<string>;
  };
  filesystem?: {
    readFile(path: string): Promise<string>;
    writeFile(path: string, data: string): Promise<void>;
    createDirectory(path: string): Promise<void>;
  };
  events?: { on(name: string, handler: (event: NeutralinoEvent) => void): Promise<void> };
  resources?: {
    /** Extract a directory bundled in resources.neu to a real path on disk. */
    extractDirectory(path: string, destination: string): Promise<string[]>;
  };
  app?: {
    exit(code?: number): Promise<void>;
  };
  window?: {
    setTitle(title: string): Promise<void>;
    minimize?(): Promise<void>;
    maximize?(): Promise<void>;
    unmaximize?(): Promise<void>;
    isMaximized?(): Promise<boolean>;
    close?(): Promise<void>;
    /** Set the window icon (path inside resources, e.g. /app/icon.png). */
    setIcon?(icon: string): Promise<void>;
    setDraggableRegion?(domId: string): Promise<void>;
    unsetDraggableRegion?(domId: string): Promise<void>;
    getPosition?(): Promise<{ x: number; y: number }>;
    /** Device pixels, like getPosition; not the same unit as CSS . */
    setPosition?(position: { x: number; y: number }): Promise<void>;
    move?(x: number, y: number): Promise<void>;
    getSize?(): Promise<{ width: number; height: number }>;
    setSize?(size: { width: number; height: number }): Promise<void>;
    beginDrag?(point: { screenX: number; screenY: number }): Promise<void>;
  };
};

declare global {
  interface Window {
    Neutralino?: NeutralinoApi;
    /** The app directory. */
    NL_PATH?: string;
    /** The host architecture (x64, arm64, armhf, ia32). */
    NL_ARCH?: string;
    /** The shell's own port. */
    NL_PORT?: string;
    /** The shell's access token (present with tokenSecurity "none"). */
    NL_TOKEN?: string;
    /** The host OS as Neutralino reports it (e.g. Windows, Linux, Darwin). */
    NL_OS?: string;
    /** The shell mode (window, chrome, browser, cloud). */
    NL_MODE?: string;
  }
}
