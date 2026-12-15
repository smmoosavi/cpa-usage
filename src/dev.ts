import { version } from "../scripts/version";
import { buildAssets } from "../scripts/assets";
import { runApp } from "./main";
await runApp(await buildAssets(),version);
