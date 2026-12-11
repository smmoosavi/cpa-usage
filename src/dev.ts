import { buildAssets } from "../scripts/assets";
import { runApp } from "./main";
await runApp(await buildAssets());
