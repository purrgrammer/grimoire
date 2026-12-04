import { createResumablePool } from "./resumable-pool";

// Sockets that survive sleep, network loss and relay restarts: half-open
// connections are detected and redialled, and a wake cuts the backoff short.
// Lives under `Relay`, so every subscription on this pool gets it.
const pool = createResumablePool();

export default pool;
