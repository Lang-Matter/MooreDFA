import { startWithBridge } from "./main.ts";
import { createEmbeddedBridge } from "./host-bridge-embedded.ts";

void startWithBridge(createEmbeddedBridge());
