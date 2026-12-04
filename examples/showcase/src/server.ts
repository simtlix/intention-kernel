import { loadConfig } from "./config.js";
import { createApp } from "./app.js";
import { createShowcaseRuntime } from "./runtime.js";

const config = loadConfig();
const runtime = await createShowcaseRuntime(config);
const app = createApp(runtime);
const server = app.listen(config.port, "127.0.0.1", (error?: Error) => {
  if (error) {
    process.stderr.write(`Could not listen on 127.0.0.1:${String(config.port)} (${(error as NodeJS.ErrnoException).code ?? error.name}).\n`);
    process.exitCode = 1;
    void runtime.close();
    return;
  }
  process.stdout.write(`Intention Kernel showcase listening on http://127.0.0.1:${String(config.port)}\n`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close(() => {
      void runtime.close().finally(() => process.exit(0));
    });
  });
}
