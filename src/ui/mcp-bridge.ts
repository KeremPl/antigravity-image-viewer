export type HostContext = {
  theme?: "light" | "dark";
  styles?: {
    variables?: Record<string, string | undefined>;
  };
  [key: string]: unknown;
};

export type ContextTextBlock = {
  type: "text";
  text: string;
  _meta?: {
    "com.google.antigravity/ui"?: {
      label?: string;
    };
    [key: string]: unknown;
  };
};

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: number;
};

const PROTOCOL_VERSION = "2026-01-26";

export function applyDocumentTheme(theme: string) {
  const root = document.documentElement;
  root.setAttribute("data-theme", theme);
  root.style.colorScheme = theme;
}

export function applyHostStyleVariables(
  variables: Record<string, string | undefined>,
  target: HTMLElement = document.documentElement,
) {
  for (const [key, value] of Object.entries(variables)) {
    if (value !== undefined) {
      target.style.setProperty(key, value);
    }
  }
}

export class LiteMcpApp {
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private hostContext: HostContext | undefined;
  private hostCapabilities: Record<string, unknown> | undefined;
  private listening = false;
  private queuedToolInput: unknown[] = [];
  private queuedToolResult: unknown[] = [];

  private _ontoolinput?: (params: unknown) => void;
  private _ontoolresult?: (params: unknown) => void;
  onhostcontextchanged?: (ctx: HostContext) => void;
  onevent?: (method: string) => void;

  constructor(private appInfo: { name: string; version: string }) {
    this.ensureListener();
  }

  get ontoolinput(): ((params: unknown) => void) | undefined {
    return this._ontoolinput;
  }
  set ontoolinput(fn: ((params: unknown) => void) | undefined) {
    this._ontoolinput = fn;
    if (fn && this.queuedToolInput.length > 0) {
      const q = this.queuedToolInput.splice(0);
      for (const p of q) fn(p);
    }
  }

  get ontoolresult(): ((params: unknown) => void) | undefined {
    return this._ontoolresult;
  }
  set ontoolresult(fn: ((params: unknown) => void) | undefined) {
    this._ontoolresult = fn;
    if (fn && this.queuedToolResult.length > 0) {
      const q = this.queuedToolResult.splice(0);
      for (const p of q) fn(p);
    }
  }

  getHostContext(): HostContext | undefined {
    return this.hostContext;
  }

  getHostCapabilities(): Record<string, unknown> | undefined {
    return this.hostCapabilities;
  }

  hasCapability(key: string): boolean {
    return Boolean(this.hostCapabilities && this.hostCapabilities[key]);
  }

  private ensureListener() {
    if (this.listening) return;
    this.listening = true;
    window.addEventListener("message", this.handleMessage);
  }

  private handleMessage = (ev: MessageEvent) => {
    const msg = ev.data;
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") return;

    // Response to an outbound request
    if (typeof msg.id === "number" && !("method" in msg)) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      window.clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    const method = typeof msg.method === "string" ? msg.method : "";
    if (!method) return;
    this.onevent?.(method);

    // Inbound request from host (must answer with matching id)
    if (msg.id !== undefined) {
      if (method === "ping" || method === "ui/resource-teardown") {
        window.parent.postMessage({ jsonrpc: "2.0", id: msg.id, result: {} }, "*");
      } else {
        window.parent.postMessage(
          {
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32601, message: `Method not found: ${method}` },
          },
          "*",
        );
      }
      return;
    }

    // Inbound notifications from host (buffer if handler not attached yet)
    if (method === "ui/notifications/tool-input") {
      if (this._ontoolinput) this._ontoolinput(msg.params);
      else this.queuedToolInput.push(msg.params);
    } else if (method === "ui/notifications/tool-result") {
      if (this._ontoolresult) this._ontoolresult(msg.params);
      else this.queuedToolResult.push(msg.params);
    } else if (method === "ui/notifications/host-context-changed") {
      const patch = (msg.params || {}) as HostContext;
      this.hostContext = { ...(this.hostContext || {}), ...patch };
      this.onhostcontextchanged?.(patch);
    }
  };

  request<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs = 15000,
  ): Promise<T> {
    this.ensureListener();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for ${method} response.`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });

      window.parent.postMessage(
        {
          jsonrpc: "2.0",
          id,
          method,
          ...(params !== undefined ? { params } : {}),
        },
        "*",
      );
    });
  }

  notify(method: string, params?: Record<string, unknown>) {
    window.parent.postMessage(
      {
        jsonrpc: "2.0",
        method,
        ...(params !== undefined ? { params } : {}),
      },
      "*",
    );
  }

  async connect(): Promise<void> {
    this.ensureListener();
    const res = await this.request<{
      hostCapabilities?: Record<string, unknown>;
      hostContext?: HostContext;
    }>(
      "ui/initialize",
      {
        appCapabilities: {},
        appInfo: this.appInfo,
        protocolVersion: PROTOCOL_VERSION,
      },
      10000,
    );
    this.hostCapabilities = res?.hostCapabilities;
    this.hostContext = res?.hostContext;
    this.notify("ui/notifications/initialized");
  }

  readServerResource<T = unknown>(uri: string): Promise<T> {
    return this.request<T>("resources/read", { uri }, 15000);
  }

  callServerTool<T = unknown>(
    name: string,
    args: Record<string, unknown>,
    timeoutMs = 4000,
  ): Promise<T> {
    return this.request<T>(
      "tools/call",
      { name, arguments: args },
      timeoutMs,
    );
  }

  sendMessage(text: string): Promise<{ isError?: boolean }> {
    return this.request<{ isError?: boolean }>(
      "ui/message",
      {
        role: "user",
        content: [{ type: "text", text }],
      },
      10000,
    );
  }

  updateModelContext(
    blocks: ContextTextBlock[],
    structuredContent?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request(
      "ui/update-model-context",
      {
        content: blocks,
        ...(structuredContent ? { structuredContent } : {}),
      },
      10000,
    );
  }
}
