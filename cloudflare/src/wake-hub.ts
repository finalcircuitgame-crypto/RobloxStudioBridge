interface WakeSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}
interface WakeSocketState {
  acceptWebSocket(socket: WakeSocket): void;
  getWebSockets(): WakeSocket[];
  setWebSocketAutoResponse?(pair: unknown): void;
}

/**
 * One hibernatable WebSocket hub per paired device.
 * Idle agents keep one socket open; MCP queue writes send a tiny wake signal.
 */
export class BridgeWakeHub {
  constructor(private readonly state: WakeSocketState) {
    const Pair = (globalThis as unknown as {
      WebSocketRequestResponsePair?: new (request: string, response: string) => unknown;
    }).WebSocketRequestResponsePair;
    if (Pair) {
      // Answer keepalive messages inside Cloudflare without waking the hibernated DO.
      this.state.setWebSocketAutoResponse?.(new Pair("ping", "pong"));
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if ((url.pathname === "/connect" || url.pathname === "/api/v1/agent/connect") && request.method === "GET") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("WebSocket upgrade required", { status: 426 });
      }

      const Pair = (globalThis as unknown as { WebSocketPair: new () => [WakeSocket, WakeSocket] }).WebSocketPair;
      const pair = new Pair();
      const client = pair[0];
      const server = pair[1];
      this.state.acceptWebSocket(server);
      server.send(JSON.stringify({ type: "ready" }));

      const responseInit = {
        status: 101,
        webSocket: client,
        headers: { "Sec-WebSocket-Protocol": "rsb-agent" }
      } as unknown as ResponseInit;
      return new Response(null, responseInit);
    }

    if (url.pathname === "/wake" && request.method === "POST") {
      const message = JSON.stringify({ type: "wake" });
      let notified = 0;
      for (const socket of this.state.getWebSockets()) {
        try {
          socket.send(message);
          notified++;
        } catch {
          try { socket.close(1011, "Wake delivery failed"); } catch {}
        }
      }
      return Response.json({ ok: true, notified });
    }

    return new Response("Not found", { status: 404 });
  }

  webSocketMessage(socket: WakeSocket, message: string | ArrayBuffer): void {
    if (message === "ping") {
      try { socket.send("pong"); } catch {}
    }
  }

  webSocketClose(socket: WakeSocket, code: number, reason: string, wasClean: boolean): void {
    try { socket.close(code, reason); } catch {}
  }

  webSocketError(socket: WakeSocket): void {
    try { socket.close(1011, "WebSocket error"); } catch {}
  }
}
