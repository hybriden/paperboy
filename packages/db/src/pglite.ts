import { createServer, type Socket } from "node:net";

const SSL_REQUEST = 80877103;
const CANCEL_REQUEST = 80877102;

export function isPgliteUrl(url: string): boolean {
  return url.startsWith("pglite:");
}

export function pgliteDataDir(url: string): string | undefined {
  const rest = url.slice("pglite:".length).replace(/^\/\//, "");
  return rest === "memory" || rest === "" ? undefined : rest;
}

export interface PgliteServer {
  url: string;
  stop: () => Promise<void>;
}

export async function startPglite(dataDir: string | undefined, port = 0): Promise<PgliteServer> {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = await PGlite.create(dataDir);
  const gate = new Gate();
  const sockets = new Set<Socket>();
  let nextId = 1;

  const server = createServer((socket) => {
    const id = nextId++;
    sockets.add(socket);
    socket.setNoDelay(true);
    let buffer = Buffer.alloc(0);
    let chain = Promise.resolve();

    const run = async (message: Buffer) => {
      await gate.acquire(id);
      try {
        const out = await db.runExclusive(() => db.execProtocolRaw(new Uint8Array(withOwnStatementNames(message, id))));
        if (out.length && socket.writable) socket.write(out);
        if (endsIdle(out)) gate.release(id);
      } catch {
        socket.destroy();
      }
    };

    socket.on("data", (data) => {
      buffer = Buffer.concat([buffer, data]);
      for (let len = frameLength(buffer); len > 0 && buffer.length >= len; len = frameLength(buffer)) {
        const message = buffer.subarray(0, len);
        buffer = buffer.subarray(len);
        if (isUntyped(message, SSL_REQUEST)) socket.write("N");
        else if (!isUntyped(message, CANCEL_REQUEST)) chain = chain.then(() => run(message));
      }
    });
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      sockets.delete(socket);
      chain = chain.then(async () => {
        if (gate.owner !== id) return;
        if (db.isInTransaction()) await db.exec("ROLLBACK").catch(() => {});
        gate.release(id);
      });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("PGlite's socket server has no TCP port");
  const bound = address.port;
  return {
    url: `postgresql://postgres@127.0.0.1:${bound}/postgres`,
    stop: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.close();
    },
  };
}

function frameLength(buf: Buffer): number {
  // Why: Startup, SSL and cancel messages have no type byte: they begin with a length whose first byte is zero.
  if (buf.length >= 5 && buf[0] !== 0) return 1 + buf.readInt32BE(1);
  return buf.length >= 4 && buf[0] === 0 ? buf.readInt32BE(0) : 0;
}

function isUntyped(message: Buffer, code: number): boolean {
  return message.length >= 8 && message.readInt32BE(4) === code;
}

function statementNameOffset(message: Buffer): number {
  const type = String.fromCharCode(message[0] ?? 0);
  if (type === "P") return 5;
  if (type === "B") return message.indexOf(0, 5) + 1;
  return (type === "D" || type === "C") && message[5] === 0x53 ? 6 : -1;
}

// Why: Prepared statements belong to a session and PGlite has only one, so two connections using the same name would collide.
function withOwnStatementNames(message: Buffer, id: number): Buffer {
  const at = statementNameOffset(message);
  if (at < 0 || message[at] === 0) return message;
  const prefix = Buffer.from(`c${id}_`);
  const scoped = Buffer.concat([message.subarray(0, at), prefix, message.subarray(at)]);
  scoped.writeInt32BE(message.readInt32BE(1) + prefix.length, 1);
  return scoped;
}

function endsIdle(out: Uint8Array): boolean {
  const n = out.length;
  return n >= 6 && out[n - 6] === 0x5a && out[n - 2] === 5 && out[n - 1] === 0x49;
}

// Why: PGlite is one session, so a connection must hold it until Postgres is idle or two clients' transactions mix.
class Gate {
  owner: number | null = null;
  private waiters: Array<() => void> = [];

  async acquire(id: number): Promise<void> {
    while (this.owner !== null && this.owner !== id) await new Promise<void>((r) => this.waiters.push(r));
    this.owner = id;
  }

  release(id: number): void {
    if (this.owner !== id) return;
    this.owner = null;
    this.waiters.splice(0).forEach((wake) => wake());
  }
}
