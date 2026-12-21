import { WebSocket as NodeWebSocket } from 'ws';

export function createNodeWsFactory(bearerToken: string) {
  return (url: string, headers?: Record<string, string>): WebSocket =>
    new NodeWebSocket(url, {
      headers: { ...headers, Authorization: 'Bearer ' + bearerToken },
    }) as unknown as WebSocket;
}
