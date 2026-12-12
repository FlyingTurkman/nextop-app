import { createApp } from "nextop-app/runtime"
import config from "../nextop.config"

// The whole Electron layer is driven by nextop.config.ts. Use `onReady` / plugins in the config
// for custom main-process logic.
createApp(config)
