import { startWithBridge } from "./main.ts";
import { createStandaloneBridge } from "./host-bridge-standalone.ts";

void startWithBridge(createStandaloneBridge());
