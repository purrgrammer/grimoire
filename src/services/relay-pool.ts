import { BlockingRelayPool } from "./blocking-relay-pool";
import { createRelayResume } from "./relay-resume";
import { createWakeSignal } from "@/lib/wake-signal";

// Sockets that survive sleep, network loss and relay restarts: half-open
// connections are detected and redialled, and a wake cuts the backoff short.
// Lives under `Relay`, so every subscription on this pool gets it.
const resume = createRelayResume({ wake$: createWakeSignal() });

const pool = new BlockingRelayPool(resume.relayOptions);
resume.attach(pool);

export default pool;
