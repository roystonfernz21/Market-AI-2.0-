declare module 'fyers-api-v3' {
  export class fyersDataSocket {
    constructor(accessToken: string, logPath?: string, loggingFlag?: boolean);
    static getInstance(accessToken: string, logPath?: string, loggingFlag?: boolean): fyersDataSocket;
    on(event: string, cb: (...args: unknown[]) => void): void;
    subscribe(symbols: string[], dataType?: boolean): void;
    unsubscribe(symbols: string[]): void;
    autoreconnect(retries?: number): void;
    connect(): void;
    close(): void;
    isConnected(): boolean;
  }
}
