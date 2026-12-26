import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { Readable } from "node:stream";

if (process.env.ARGUS_SMOKE_MOCK === "monitor") {
  let calls = 0;
  https.request = (options, callback) => {
    if (options.hostname !== "93.184.216.34" || options.path !== "/step58-smoke") {
      throw new Error("Unexpected smoke monitor target");
    }
    const request = new EventEmitter();
    let pending;
    request.end = () => {
      pending = setImmediate(() => {
        const response = Readable.from([Buffer.from("synthetic check")]);
        response.statusCode = ++calls === 1 ? 503 : 200;
        response.complete = true;
        callback(response);
      });
      return request;
    };
    request.destroy = () => {
      clearImmediate(pending);
      return request;
    };
    return request;
  };
  syncBuiltinESMExports();
} else if (process.env.ARGUS_SMOKE_MOCK === "email") {
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.href !== "https://api.resend.com/emails" || init?.method !== "POST") {
      throw new Error("Unexpected smoke email request");
    }
    const { to } = JSON.parse(init.body);
    if ([to].flat().join() !== "smoke@example.test") throw new Error("Unexpected smoke email recipient");
    return Response.json({ id: randomUUID() });
  };
} else {
  throw new Error("Select a smoke mock explicitly");
}
