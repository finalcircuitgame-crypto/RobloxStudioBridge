interface WakeSocketState {
  acceptWebSocket(socket: WebSocket): void;
  getWebSockets(): WebSocket[];
}

/**
 * One hibernatable WebSocket hub per paired device.
 * Idle agents keep one socket open; MCP queue writes send a tiny wake signal.
 */
export class BridgeWakeHub {
  constructor(private readonly state: WakeSocketState) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/connect" && request.method === "GET") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("WebSocket upgrade required", { status: 426 });
      }

      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      this.state.acceptWebSocket(server);
      server.send(JSON.stringify({ type: "ready" }));

      return new Response(null, {
        status: 101,
        webSocket: client,
        headers: { "Sec-WebSocket-Protocol": "rsb-agent" }
      });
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

  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
    if (message === "ping") {
      try { socket.send("pong"); } catch {}
    }
  }

  webSocketClose(socket: WebSocket, code: number, reason: string, wasClean: boolean): void {
    try { socket.close(code, reason); } catch {}
  }

  webSocketError(socket: WebSocket): void {
    try { socket.close(1011, "WebSocket error"); } catch {}
  }
}
